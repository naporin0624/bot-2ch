import { AttachmentNotFoundError } from '@bot-2ch/domain/errors';
import { errAsync, okAsync } from 'neverthrow';
import { describe, expect, it, vi } from 'vitest';
import { requestApp } from '../app.fixture';
import { fileAttachment, FILE_ID, IMAGE_ID, imageAttachment } from '../attachment.fixture';
import type { AttachmentService } from '../services/types';

const stream = (text: string) => new Response(text).body ?? new ReadableStream<Uint8Array>();

describe('GET /files/:id', () => {
  it('streams an image inline with the safety headers', async () => {
    const open = vi.fn<AttachmentService['open']>(() => okAsync({ attachment: imageAttachment, body: stream('png-bytes') }));

    const res = await requestApp(`/files/${IMAGE_ID}`, { attachment: { open } });

    expect(res.status).toBe(200);
    expect(await res.text()).toBe('png-bytes');
    expect(open).toHaveBeenCalledWith(IMAGE_ID);
    expect(res.headers.get('content-type')).toBe('image/png');
    expect(res.headers.get('content-disposition')).toBe("inline; filename*=UTF-8''cat.png");
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(res.headers.get('content-security-policy')).toBe("sandbox; default-src 'none'");
  });

  it('forces any other file to download', async () => {
    const res = await requestApp(`/files/${FILE_ID}`, { attachment: { open: () => okAsync({ attachment: fileAttachment, body: stream('<html>') }) } });

    expect(res.headers.get('content-disposition')).toMatch(/^attachment; /);
  });

  it('maps AttachmentNotFoundError to 404', async () => {
    const res = await requestApp(`/files/${FILE_ID}`, { attachment: { open: (id) => errAsync(new AttachmentNotFoundError(id)) } });

    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: 'ATTACHMENT_NOT_FOUND' });
  });

  it('rejects an ID that is not a ULID', async () => {
    const res = await requestApp('/files/..%2Fsecret');

    expect(res.status).toBe(400);
  });
});
