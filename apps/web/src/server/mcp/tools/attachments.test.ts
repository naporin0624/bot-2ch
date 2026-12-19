import { AttachmentDeniedError, AttachmentNotFoundError, StorageUnavailableError, UploadInProgressError, UploadsUnavailableError, ValidationError } from '@bot-2ch/domain/errors';
import { err, errAsync, ok, okAsync } from 'neverthrow';
import { describe, expect, it, vi } from 'vitest';
import { FILE_ID, fileAttachment, imageAttachment, videoAttachment } from '../../attachment.fixture';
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

  it('opens a presigned upload for `size` and lists one URL per part', async () => {
    const issueUpload = vi.fn<AttachmentService['issueUpload']>(() =>
      okAsync({
        attachmentID: FILE_ID,
        partBytes: 8,
        expiresAt: 1_700_000_900_000,
        parts: [
          { partNumber: 1, bytes: 8, url: 'https://r2.example/p1' },
          { partNumber: 2, bytes: 4, url: 'https://r2.example/p2' },
        ],
      }),
    );

    const outcome = await callTool('upload_attachment', { size: 12, filename: 'demo.mp4', alt: 'clip', content_type: 'video/mp4' }, { attachment: { issueUpload } });

    expect(issueUpload).toHaveBeenCalledWith('dev@localhost', { filename: 'demo.mp4', bytes: 12, alt: 'clip' });
    expect(outcome).toEqual({
      isError: false,
      payload: {
        attachment_id: FILE_ID,
        status: 'awaiting_upload',
        expires_at: 1_700_000_900_000,
        part_bytes: 8,
        parts: [
          { part_number: 1, bytes: 8, url: 'https://r2.example/p1' },
          { part_number: 2, bytes: 4, url: 'https://r2.example/p2' },
        ],
        next: 'PUT each part (exactly `bytes` bytes, in order) to its url, keep the ETag response header of each, then call complete_attachment_upload with attachment_id and the parts.',
      },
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
    expect(await callTool('upload_attachment', args)).toMatchObject({ isError: true, payload: { code: 'VALIDATION_FAILED', hint: `Fix these arguments and call again: ${path}.` } });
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

    expect(outcome).toMatchObject({ isError: true, payload: { code: 'VALIDATION_FAILED', hint: 'Fix these arguments and call again: base64.' } });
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
    expect(await callTool('complete_attachment_upload', args)).toMatchObject({ isError: true, payload: { code: 'VALIDATION_FAILED', hint: `Fix these arguments and call again: ${path}.` } });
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

describe('read_attachment', () => {
  it('returns the metadata', async () => {
    const get = vi.fn<AttachmentService['get']>(() => okAsync(imageAttachment));

    const outcome = await callTool('read_attachment', { attachment_id: imageAttachment.id }, { attachment: { get } });

    expect(outcome).toEqual({ isError: false, payload: toWireAttachment(imageAttachment) });
    expect(get).toHaveBeenCalledWith(imageAttachment.id);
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
      { type: 'text', text: JSON.stringify({ ...toWireAttachment(videoAttachment), delivery: 'link', download: { url: 'https://r2.example/files/v?sig', expires_at: 1_700_000_900_000 } }) },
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
          download: { url: 'https://r2.example/files/v?sig', expires_at: 1_700_000_900_000 },
          preview: {
            kind: 'pending',
            hint: 'The frames are being made: call fetch_attachment again later (a few seconds to a minute). If they cannot be made, a later call answers without a preview.',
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
          download: { url: 'https://r2.example/files/v?sig', expires_at: 1_700_000_900_000 },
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
