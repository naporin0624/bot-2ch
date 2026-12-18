import { AttachmentDeniedError, AttachmentNotFoundError, ValidationError } from '@bot-2ch/domain/errors';
import { err, errAsync, ok, okAsync } from 'neverthrow';
import { describe, expect, it, vi } from 'vitest';
import { FILE_ID, fileAttachment, imageAttachment } from '../../attachment.fixture';
import { BASE64_UPLOAD_MAX_BYTES } from '../../limits';
import type { AttachmentService } from '../../services/types';
import { callTool, listTools } from '../mcp.fixture';
import { toWireAttachment } from '../wire';
import { MAX_BASE64_CHARS, toAttachmentSource } from './attachments';

describe('toAttachmentSource', () => {
  it.each([
    [{ url: 'https://example.com/a.png' }, ok({ kind: 'url', url: 'https://example.com/a.png' })],
    [{ base64: 'aGk=' }, ok({ kind: 'base64', data: 'aGk=' })],
    [{ url: 'https://example.com/a.png', base64: 'aGk=' }, err(new ValidationError([{ path: 'url', message: 'give either url or base64, not both' }]))],
    [{}, err(new ValidationError([{ path: 'url', message: 'give url or base64' }]))],
  ] as const)('%j', (args, expected) => {
    expect(toAttachmentSource(args)).toEqual(expected);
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

  it.each([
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

    expect(tool?.description).toContain('`base64` up to 8 MiB');
  });

  it('explains a denial', async () => {
    const outcome = await callTool('upload_attachment', { base64: 'aGk=', filename: 'a.exe' }, { attachment: { upload: () => errAsync(new AttachmentDeniedError('denylisted-extension')) } });

    expect(outcome).toMatchObject({ isError: true, payload: { code: 'ATTACHMENT_DENIED', hint: expect.stringContaining('Executable') } });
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
