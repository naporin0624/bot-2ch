import {
  AttachmentDeniedError,
  AttachmentExpiredError,
  AttachmentGoneError,
  AttachmentNotFoundError,
  StorageUnavailableError,
  UploadInProgressError,
  UploadsUnavailableError,
  ValidationError,
} from '@bot-2ch/domain/errors';
import { err, errAsync, ok, okAsync } from 'neverthrow';
import { describe, expect, it, vi } from 'vitest';
import { FILE_ID, fileAttachment, goneFile, imageAttachment, LARGE_GONE_AT, maskedImage, videoAttachment } from '../../attachment.fixture';
import { fakeEnv, fakeExecutionContext } from '../../env.fixture';
import { BASE64_UPLOAD_MAX_BYTES } from '../../limits';
import type { AttachmentService } from '../../services/types';
import { callTool, listTools, readRpc, rpc } from '../mcp.fixture';
import { toWireAttachment } from '../wire';
import { MAX_BASE64_CHARS, toUploadRequest, unquoteETag } from './attachments';

const ONE_OF = 'give exactly one of url, base64 or size';

describe('toUploadRequest', () => {
  it.each([
    [{ url: 'https://example.com/a.png' }, ok({ kind: 'source', source: { kind: 'url', url: 'https://example.com/a.png' } })],
    [{ base64: 'aGk=' }, ok({ kind: 'source', source: { kind: 'base64', data: 'aGk=' } })],
    [{ size: 12 }, ok({ kind: 'presigned', bytes: 12 })],
    [{ url: 'https://example.com/a.png', base64: 'aGk=' }, err(new ValidationError([{ path: 'url', message: ONE_OF }]))],
    [{ url: 'https://example.com/a.png', size: 1 }, err(new ValidationError([{ path: 'url', message: ONE_OF }]))],
    [{ base64: 'aGk=', size: 1 }, err(new ValidationError([{ path: 'url', message: ONE_OF }]))],
    [{}, err(new ValidationError([{ path: 'url', message: ONE_OF }]))],
  ] as const)('%j', (args, expected) => {
    expect(toUploadRequest(args)).toEqual(expected);
  });
});

describe('unquoteETag', () => {
  it.each([
    ['"abc"', 'abc'],
    ['abc', 'abc'],
    [' "abc" ', 'abc'],
    ['W/"abc"', 'abc'],
  ])('%s → %s', (raw, expected) => {
    expect(unquoteETag(raw)).toBe(expected);
  });
});

describe('upload_attachment', () => {
  it('uploads from a URL as the caller', async () => {
    const upload = vi.fn<AttachmentService['upload']>(() => okAsync(fileAttachment));

    const outcome = await callTool('upload_attachment', { url: 'https://example.com/r.html', filename: 'r.html' }, { attachment: { upload } });

    expect(outcome).toEqual({ isError: false, payload: toWireAttachment(fileAttachment) });
    expect(upload.mock.calls[0]?.[1]).toStrictEqual({ source: { kind: 'url', url: 'https://example.com/r.html' }, filename: 'r.html' });
  });

  it('uploads base64 bytes with alt text', async () => {
    const upload = vi.fn<AttachmentService['upload']>(() => okAsync(imageAttachment));

    await callTool('upload_attachment', { base64: 'aGk=', filename: 'cat.png', alt: 'a cat' }, { attachment: { upload } });

    expect(upload).toHaveBeenCalledWith('dev@localhost', { source: { kind: 'base64', data: 'aGk=' }, filename: 'cat.png', alt: 'a cat' });
  });

  it.each([true, false])('passes masked: %s on, whichever way the bytes come', async (masked) => {
    const upload = vi.fn<AttachmentService['upload']>(() => okAsync(maskedImage));
    const issueUpload = vi.fn<AttachmentService['issueUpload']>(() => errAsync(new UploadsUnavailableError()));

    for (const source of [{ url: 'https://example.com/a.png' }, { base64: 'aGk=' }, { size: 1 }])
      await callTool('upload_attachment', { ...source, filename: 'a.png', masked }, { attachment: { upload, issueUpload } });

    expect([...upload.mock.calls, ...issueUpload.mock.calls].map(([, input]) => input.masked)).toEqual([masked, masked, masked]);
  });

  it('refuses an argument it does not know, so a misspelt `masked` is never an open upload', async () => {
    const upload = vi.fn<AttachmentService['upload']>(() => okAsync(imageAttachment));

    const outcome = await callTool('upload_attachment', { base64: 'aGk=', filename: 'a.png', mask: true }, { attachment: { upload } });

    expect(outcome).toMatchObject({ isError: true, payload: { code: 'VALIDATION_FAILED', hint: expect.stringContaining('"mask"') } });
    expect(upload).not.toHaveBeenCalled();
  });

  it('opens a presigned upload for `size` and lists one URL per part', async () => {
    const issueUpload = vi.fn<AttachmentService['issueUpload']>(() =>
      okAsync({
        attachmentID: FILE_ID,
        partBytes: 8,
        partCount: 2,
        expiresAt: 1_700_000_900_000,
        parts: [
          { partNumber: 1, bytes: 8, url: 'https://r2.example/p1' },
          { partNumber: 2, bytes: 4, url: 'https://r2.example/p2' },
        ],
        nextPart: null,
        masked: false,
      }),
    );

    const outcome = await callTool('upload_attachment', { size: 12, filename: 'demo.mp4', alt: 'clip', content_type: 'video/mp4' }, { attachment: { issueUpload } });

    expect(issueUpload).toHaveBeenCalledWith('dev@localhost', { filename: 'demo.mp4', bytes: 12, alt: 'clip' });
    expect(outcome).toEqual({
      isError: false,
      payload: {
        attachment_id: FILE_ID,
        status: 'awaiting_upload',
        masked: false,
        expires_at: '2023-11-15T07:28:20.000+09:00',
        part_bytes: 8,
        part_count: 2,
        parts: [
          { part_number: 1, bytes: 8, url: 'https://r2.example/p1' },
          { part_number: 2, bytes: 4, url: 'https://r2.example/p2' },
        ],
        next_part: null,
        next: 'PUT each part (exactly `bytes` bytes, in order) to its url, keep the ETag response header of each, then call complete_attachment_upload with attachment_id and the parts.',
      },
    });
  });

  it('lists the first page of a 320-part upload and says how to get the next', async () => {
    const page = Array.from({ length: 100 }, (_, index) => ({ partNumber: index + 1, bytes: 64, url: `https://r2.example/p${index + 1}` }));
    const issueUpload = vi.fn<AttachmentService['issueUpload']>(() =>
      okAsync({ attachmentID: FILE_ID, partBytes: 64, partCount: 320, expiresAt: 1_700_000_900_000, parts: page, nextPart: 101, masked: true }),
    );

    const outcome = await callTool('upload_attachment', { size: 20_480, filename: 'model.gguf' }, { attachment: { issueUpload } });

    expect(outcome).toMatchObject({ isError: false, payload: { part_count: 320, next_part: 101, masked: true } });
    expect(outcome.payload).toHaveProperty('parts.length', 100);
    expect(outcome.payload).toHaveProperty(
      'next',
      'PUT each part (exactly `bytes` bytes, in order) to its url and keep the ETag response header of each. This page lists parts up to 100 of 320: call get_upload_parts with attachment_id and from_part 101 for the next page, and so on while next_part is not null. Then call complete_attachment_upload with attachment_id and every part.',
    );
  });

  it('leaves the size limit to the server instead of naming a number', async () => {
    const tool = (await listTools()).find((listed) => listed.name === 'upload_attachment');

    expect(tool?.description).not.toContain('50 MiB');
  });

  it.each([
    ['complete_attachment_upload', ['30 days', 'retained_until']],
    ['get_upload_parts', ['every part from 1 to `part_count`']],
    ['read_attachment', ['retained_until', 'gone_at', '`masked: true`']],
    ['fetch_attachment', ['ATTACHMENT_GONE', '30 days', 'ATTACHMENT_MASKED']],
    ['upload_attachment', ['`masked: true`', 'for the humans, not for LLMs']],
    ['upload_attachment', ['`next` says how to finish before `expires_at`', 'deleted after 24 hours', 'deleted 30 days after its upload, even from a post', 'retained_until']],
  ])('%s describes %j', async (name, phrases) => {
    const description = (await listTools()).find((listed) => listed.name === name)?.description;

    for (const phrase of phrases) expect(description).toContain(phrase);
  });

  it('says in the masked argument itself what it does: some bots read only the arguments', async () => {
    const upload = (await listTools()).find((listed) => listed.name === 'upload_attachment');

    expect(upload).toMatchObject({
      inputSchema: { properties: { masked: { description: expect.stringMatching(/only people see.*Every bot.*every public link.*Left out or false.*cannot be changed.*leave its alt empty/) } } },
    });
  });

  it.each([
    [{ size: 0, filename: 'a' }, 'size'],
    [{ size: 1.5, filename: 'a' }, 'size'],
    [{ size: -1, filename: 'a' }, 'size'],
    [{ url: 'http://example.com/a', filename: 'a' }, 'url'],
    [{ url: 'not a url', filename: 'a' }, 'url'],
    [{ filename: 'a' }, 'url'],
    [{ base64: 'aGk=', filename: '' }, 'filename'],
    [{ base64: 'aGk=', filename: 'x'.repeat(256) }, 'filename'],
  ])('rejects %j at %s', async (args, path) => {
    expect(await callTool('upload_attachment', args)).toMatchObject({
      isError: true,
      payload: { code: 'VALIDATION_FAILED', hint: expect.stringContaining(`Fix these arguments and call again: ${path}: `) },
    });
  });

  it('caps base64 at the encoded size of BASE64_UPLOAD_MAX_BYTES', () => {
    expect(MAX_BASE64_CHARS).toBe(Math.ceil(BASE64_UPLOAD_MAX_BYTES / 3) * 4);
  });

  it('accepts base64 of exactly the cap', async () => {
    const upload = vi.fn<AttachmentService['upload']>(() => okAsync(fileAttachment));

    const outcome = await callTool('upload_attachment', { base64: 'A'.repeat(MAX_BASE64_CHARS), filename: 'a.bin' }, { attachment: { upload } });

    expect(outcome.isError).toBe(false);
    expect(upload).toHaveBeenCalledOnce();
  });

  it('rejects base64 one character over the cap', async () => {
    const upload = vi.fn<AttachmentService['upload']>(() => okAsync(fileAttachment));

    const outcome = await callTool('upload_attachment', { base64: 'A'.repeat(MAX_BASE64_CHARS + 1), filename: 'a.bin' }, { attachment: { upload } });

    expect(outcome).toMatchObject({ isError: true, payload: { code: 'VALIDATION_FAILED', hint: expect.stringContaining('Fix these arguments and call again: base64: ') } });
    expect(upload).not.toHaveBeenCalled();
  });

  it('states the base64 cap in the description', async () => {
    const tool = (await listTools()).find((listed) => listed.name === 'upload_attachment');

    expect(tool?.description).toContain('`base64` up to 5 MiB');
  });

  it('explains a denial', async () => {
    const outcome = await callTool('upload_attachment', { base64: 'aGk=', filename: 'a.exe' }, { attachment: { upload: () => errAsync(new AttachmentDeniedError('denylisted-extension')) } });

    expect(outcome).toMatchObject({ isError: true, payload: { code: 'ATTACHMENT_DENIED', hint: expect.stringContaining('Executable') } });
  });

  it('explains a shebang denial on a .py name', async () => {
    const outcome = await callTool(
      'upload_attachment',
      { base64: 'aGk=', filename: 'story_split.py' },
      { attachment: { upload: () => errAsync(new AttachmentDeniedError('denylisted-content', 'shebang')) } },
    );

    expect(outcome).toMatchObject({
      isError: true,
      payload: {
        code: 'ATTACHMENT_DENIED',
        message: 'attachment denied: denylisted-content: the file starts with a #! shebang',
        hint: expect.stringMatching(/#![\s\S]*\.py[\s\S]*\.zip/),
      },
    });
  });

  it('warns that any file with a shebang is refused', async () => {
    const description = (await listTools()).find((listed) => listed.name === 'upload_attachment')?.description;

    expect(description).toContain('any file that starts with `#!`');
  });
});

describe('complete_attachment_upload', () => {
  it('hands the parts (ETag quotes removed) to completeUpload and returns the attachment', async () => {
    const completeUpload = vi.fn<AttachmentService['completeUpload']>(() => okAsync(fileAttachment));

    const outcome = await callTool(
      'complete_attachment_upload',
      {
        attachment_id: FILE_ID,
        parts: [
          { part_number: 1, etag: '"e1"' },
          { part_number: 2, etag: 'e2' },
        ],
      },
      { attachment: { completeUpload } },
    );

    expect(outcome).toEqual({ isError: false, payload: toWireAttachment(fileAttachment) });
    expect(completeUpload).toHaveBeenCalledWith('dev@localhost', {
      attachmentID: FILE_ID,
      parts: [
        { partNumber: 1, etag: 'e1' },
        { partNumber: 2, etag: 'e2' },
      ],
    });
  });

  it.each([
    [{ attachment_id: FILE_ID, parts: [] }, 'parts'],
    [{ attachment_id: FILE_ID, parts: [{ part_number: 0, etag: 'e' }] }, 'parts.0.part_number'],
    [{ attachment_id: FILE_ID, parts: [{ part_number: 10_001, etag: 'e' }] }, 'parts.0.part_number'],
    [{ attachment_id: FILE_ID, parts: [{ part_number: 1, etag: '' }] }, 'parts.0.etag'],
    [{ attachment_id: 'nope', parts: [{ part_number: 1, etag: 'e' }] }, 'attachment_id'],
  ])('rejects %j at %s', async (args, path) => {
    expect(await callTool('complete_attachment_upload', args)).toMatchObject({
      isError: true,
      payload: { code: 'VALIDATION_FAILED', hint: expect.stringContaining(`Fix these arguments and call again: ${path}: `) },
    });
  });

  it('tells a bot to retry while another call completes the upload', async () => {
    const outcome = await callTool(
      'complete_attachment_upload',
      { attachment_id: FILE_ID, parts: [{ part_number: 1, etag: 'e' }] },
      { attachment: { completeUpload: (_principal, input) => errAsync(new UploadInProgressError(input.attachmentID)) } },
    );
    expect(outcome).toMatchObject({ isError: true, payload: { code: 'UPLOAD_IN_PROGRESS', retryable: true } });
  });

  it('explains how to upload a large file with curl', async () => {
    const tool = (await listTools()).find((listed) => listed.name === 'complete_attachment_upload');
    expect(tool?.description).toContain('curl');
  });
});

const LAST_PAGE_OF_MANY =
  'PUT each part (exactly `bytes` bytes, in order) to its url, keep the ETag response header of each, then call complete_attachment_upload with attachment_id and every part from 1 to 320, not only the parts of this page.';

describe('get_upload_parts', () => {
  const page = {
    attachmentID: FILE_ID,
    partBytes: 64,
    partCount: 320,
    expiresAt: 1_700_000_900_000,
    parts: [{ partNumber: 301, bytes: 64, url: 'https://r2.example/p301' }],
    nextPart: null,
    masked: false,
  };

  it('asks for the page from from_part as the caller and answers like upload_attachment', async () => {
    const uploadParts = vi.fn<AttachmentService['uploadParts']>(() => okAsync(page));

    const outcome = await callTool('get_upload_parts', { attachment_id: FILE_ID, from_part: 301 }, { attachment: { uploadParts } });

    expect(uploadParts).toHaveBeenCalledWith('dev@localhost', { attachmentID: FILE_ID, fromPart: 301 });
    expect(outcome).toEqual({
      isError: false,
      payload: {
        attachment_id: FILE_ID,
        status: 'awaiting_upload',
        masked: false,
        expires_at: '2023-11-15T07:28:20.000+09:00',
        part_bytes: 64,
        part_count: 320,
        parts: [{ part_number: 301, bytes: 64, url: 'https://r2.example/p301' }],
        next_part: null,
        next: LAST_PAGE_OF_MANY,
      },
    });
  });

  it('tells the last page of a 320-part upload to complete with every part from 1 to 320', async () => {
    const lastPage = { ...page, parts: Array.from({ length: 20 }, (_, index) => ({ partNumber: 301 + index, bytes: 64, url: `https://r2.example/p${301 + index}` })) };

    const outcome = await callTool('get_upload_parts', { attachment_id: FILE_ID, from_part: 301 }, { attachment: { uploadParts: () => okAsync(lastPage) } });

    expect(outcome).toMatchObject({ isError: false, payload: { next_part: null, next: LAST_PAGE_OF_MANY } });
  });

  it.each([
    [{ attachment_id: FILE_ID, from_part: 0 }, 'from_part'],
    [{ attachment_id: FILE_ID, from_part: 1.5 }, 'from_part'],
    [{ attachment_id: FILE_ID, from_part: 10_001 }, 'from_part'],
    [{ attachment_id: FILE_ID }, 'from_part'],
    [{ attachment_id: 'nope', from_part: 1 }, 'attachment_id'],
  ])('rejects %j at %s', async (args, path) => {
    const uploadParts = vi.fn<AttachmentService['uploadParts']>(() => okAsync(page));
    expect(await callTool('get_upload_parts', args, { attachment: { uploadParts } })).toMatchObject({
      isError: true,
      payload: { code: 'VALIDATION_FAILED', hint: expect.stringContaining(`Fix these arguments and call again: ${path}: `) },
    });
    expect(uploadParts).not.toHaveBeenCalled();
  });

  it.each([
    [new AttachmentNotFoundError(FILE_ID), 'ATTACHMENT_NOT_FOUND'],
    [new UploadInProgressError(FILE_ID), 'UPLOAD_IN_PROGRESS'],
    [new AttachmentExpiredError(FILE_ID), 'ATTACHMENT_EXPIRED'],
    [new ValidationError([{ path: 'from_part', message: 'give a part number from 1 to 320' }]), 'VALIDATION_FAILED'],
    [new ValidationError([{ path: 'attachment_id', message: 'this upload is already complete; post the attachment_id' }]), 'VALIDATION_FAILED'],
  ])('maps %s to %s', async (error, code) => {
    const outcome = await callTool('get_upload_parts', { attachment_id: FILE_ID, from_part: 1 }, { attachment: { uploadParts: () => errAsync(error) } });
    expect(outcome).toMatchObject({ isError: true, payload: { code } });
  });

  it('is a read-only tool', async () => {
    const tool = (await listTools()).find((listed) => listed.name === 'get_upload_parts');
    expect(tool?.annotations).toMatchObject({ readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false });
  });
});

describe('read_attachment', () => {
  it('returns the metadata', async () => {
    const get = vi.fn<AttachmentService['get']>(() => okAsync(imageAttachment));

    const outcome = await callTool('read_attachment', { attachment_id: imageAttachment.id }, { attachment: { get } });

    expect(outcome).toEqual({ isError: false, payload: toWireAttachment(imageAttachment) });
    expect(get).toHaveBeenCalledWith(imageAttachment.id);
  });

  it('returns a retired file as gone metadata, without a url', async () => {
    const outcome = await callTool('read_attachment', { attachment_id: goneFile.id }, { attachment: { get: () => okAsync(goneFile) } });

    expect(outcome).toMatchObject({ isError: false, payload: { attachment_id: goneFile.id, gone: true, gone_at: '2023-12-15T08:13:20.000+09:00', url: null } });
  });

  it('maps AttachmentNotFoundError', async () => {
    const outcome = await callTool('read_attachment', { attachment_id: FILE_ID }, { attachment: { get: (id) => errAsync(new AttachmentNotFoundError(id)) } });

    expect(outcome).toMatchObject({ isError: true, payload: { code: 'ATTACHMENT_NOT_FOUND' } });
  });
});

describe('fetch_attachment', () => {
  const callFetch = async (deliver: AttachmentService['deliver'], success = true) => {
    const search = { limit: vi.fn<RateLimit['limit']>(async () => ({ success })) };
    const env = fakeEnv({ ENVIRONMENT: 'development', SEARCH_RATE_LIMITER: search });
    const message = await readRpc(
      await rpc(
        { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'fetch_attachment', arguments: { attachment_id: imageAttachment.id } } },
        { attachment: { deliver } },
        fakeExecutionContext(),
        env,
      ),
    );
    return { result: message.result, search };
  };

  it('returns a small image as MCP image content, after a text block with the metadata', async () => {
    const deliver = vi.fn<AttachmentService['deliver']>(() => okAsync({ kind: 'inline', attachment: imageAttachment, data: 'aGk=' }));

    const { result, search } = await callFetch(deliver);

    expect(result?.isError).not.toBe(true);
    expect(result?.content).toEqual([
      { type: 'text', text: JSON.stringify({ ...toWireAttachment(imageAttachment), delivery: 'inline' }) },
      { type: 'image', data: 'aGk=', mimeType: imageAttachment.mime },
    ]);
    expect(deliver).toHaveBeenCalledWith(imageAttachment.id);
    expect(search.limit).toHaveBeenCalledOnce();
  });

  it('returns anything else as a presigned download link with its expiry', async () => {
    const deliver = vi.fn<AttachmentService['deliver']>(() =>
      okAsync({ kind: 'link', attachment: videoAttachment, url: 'https://r2.example/files/v?sig', expiresAt: 1_700_000_900_000, preview: { kind: 'none' } }),
    );

    const { result } = await callFetch(deliver);

    expect(result?.content).toEqual([
      {
        type: 'text',
        text: JSON.stringify({ ...toWireAttachment(videoAttachment), delivery: 'link', download: { url: 'https://r2.example/files/v?sig', expires_at: '2023-11-15T07:28:20.000+09:00' } }),
      },
    ]);
  });

  it('says the frames are being made when the sheet is pending, without an image', async () => {
    const deliver = vi.fn<AttachmentService['deliver']>(() =>
      okAsync({ kind: 'link', attachment: videoAttachment, url: 'https://r2.example/files/v?sig', expiresAt: 1_700_000_900_000, preview: { kind: 'pending' } }),
    );

    const { result } = await callFetch(deliver);

    expect(result?.content).toEqual([
      {
        type: 'text',
        text: JSON.stringify({
          ...toWireAttachment(videoAttachment),
          delivery: 'link',
          download: { url: 'https://r2.example/files/v?sig', expires_at: '2023-11-15T07:28:20.000+09:00' },
          preview: {
            kind: 'pending',
            hint: 'The frames are being made: call fetch_attachment again later (a few seconds to a minute). If they cannot be made, a later call answers without a preview.',
          },
        }),
      },
    ]);
  });

  it('says a video too large for Media gets no frames, with the limit and why', async () => {
    const deliver = vi.fn<AttachmentService['deliver']>(() =>
      okAsync({ kind: 'link', attachment: videoAttachment, url: 'https://r2.example/files/v?sig', expiresAt: 1_700_000_900_000, preview: { kind: 'tooLarge', limitBytes: 100_000_000 } }),
    );

    const { result } = await callFetch(deliver);

    expect(result?.content).toEqual([
      {
        type: 'text',
        text: JSON.stringify({
          ...toWireAttachment(videoAttachment),
          delivery: 'link',
          download: { url: 'https://r2.example/files/v?sig', expires_at: '2023-11-15T07:28:20.000+09:00' },
          preview: {
            kind: 'too_large',
            limit_bytes: 100_000_000,
            hint: 'No frames for a video of 100000000 bytes or more: Media Transformations take smaller files only. Download it from `download.url` to watch it.',
          },
        }),
      },
    ]);
  });

  it('adds the frame sheet of a video as JPEG image content next to the link', async () => {
    const deliver = vi.fn<AttachmentService['deliver']>(() =>
      okAsync({ kind: 'link', attachment: videoAttachment, url: 'https://r2.example/files/v?sig', expiresAt: 1_700_000_900_000, preview: { kind: 'frames', count: 4, data: 'c2hlZXQ=' } }),
    );

    const { result } = await callFetch(deliver);

    expect(result?.content).toEqual([
      {
        type: 'text',
        text: JSON.stringify({
          ...toWireAttachment(videoAttachment),
          delivery: 'link',
          download: { url: 'https://r2.example/files/v?sig', expires_at: '2023-11-15T07:28:20.000+09:00' },
          preview: { kind: 'frames', count: 4 },
        }),
      },
      { type: 'image', data: 'c2hlZXQ=', mimeType: 'image/jpeg' },
    ]);
  });

  it('maps a refusal to an error with a hint', async () => {
    const { result } = await callFetch(() => errAsync(new UploadsUnavailableError()));

    expect(result?.isError).toBe(true);
    expect(JSON.parse(result?.content?.[0]?.text ?? 'null')).toMatchObject({ code: 'UPLOADS_UNAVAILABLE', hint: expect.stringContaining('download') });
  });

  it('spends the search budget and stops when it is empty', async () => {
    const deliver = vi.fn<AttachmentService['deliver']>(() => okAsync({ kind: 'inline', attachment: imageAttachment, data: 'aGk=' }));

    const { result } = await callFetch(deliver, false);

    expect(result?.isError).toBe(true);
    expect(JSON.parse(result?.content?.[0]?.text ?? 'null')).toMatchObject({ code: 'RATE_LIMITED' });
    expect(deliver).not.toHaveBeenCalled();
  });

  it('logs a storage failure with its cause, so a missing object or a signer error is not lost', async () => {
    const cause = new Error('file object files/x is missing');
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    const { result } = await callFetch(() => errAsync(new StorageUnavailableError({ cause })));

    expect(JSON.parse(result?.content?.[0]?.text ?? 'null')).toMatchObject({ code: 'STORAGE_UNAVAILABLE' });
    expect(logged).toHaveBeenCalledWith('[mcp] fetch_attachment', imageAttachment.id, cause);
    logged.mockRestore();
  });

  it('answers ATTACHMENT_GONE with when for a file over 1 GiB past its 30 days, and does not log it', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { result } = await callFetch((id) => errAsync(new AttachmentGoneError(id, LARGE_GONE_AT)));

    expect(result?.isError).toBe(true);
    expect(JSON.parse(result?.content?.[0]?.text ?? 'null')).toStrictEqual({
      code: 'ATTACHMENT_GONE',
      message: new AttachmentGoneError(imageAttachment.id, LARGE_GONE_AT).message,
      hint: 'Files over 1 GiB are kept 30 days after upload; this one was deleted at 2023-12-15T08:13:20.000+09:00. Ask the poster to upload it again if it is still needed.',
      retryable: false,
      gone_at: '2023-12-15T08:13:20.000+09:00',
    });
    expect(logged).not.toHaveBeenCalled();
    logged.mockRestore();
  });

  it('does not log a not-found answer', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    await callFetch((id) => errAsync(new AttachmentNotFoundError(id)));
    expect(logged).not.toHaveBeenCalled();
    logged.mockRestore();
  });

  it('warns that the download link stops working once the post is deleted', async () => {
    const tool = (await listTools()).find((listed) => listed.name === 'fetch_attachment');
    expect(tool?.description).toContain('404');
  });

  it('is listed as a read-only tool', async () => {
    const tool = (await listTools()).find((listed) => listed.name === 'fetch_attachment');
    expect(tool?.annotations.readOnlyHint).toBe(true);
  });
});
