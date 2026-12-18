import { AttachmentNotFoundError } from '@bot-2ch/domain/errors';
import { errAsync, okAsync } from 'neverthrow';
import { describe, expect, it, vi } from 'vitest';
import { requestApp } from '../app.fixture';
import { fileAttachment, FILE_ID, IMAGE_ID, imageAttachment, VIDEO_ID, videoAttachment } from '../attachment.fixture';
import type { AttachmentService } from '../services/types';

const stream = (text: string) => new Response(text).body ?? new ReadableStream<Uint8Array>();

describe('GET /files/:id', () => {
  it('streams an image inline with the safety headers', async () => {
    const open = vi.fn<AttachmentService['open']>(() => okAsync({ kind: 'whole' as const, attachment: imageAttachment, body: stream('png-bytes') }));

    const res = await requestApp(`/files/${IMAGE_ID}`, { attachment: { open } });

    expect(res.status).toBe(200);
    expect(await res.text()).toBe('png-bytes');
    expect(open).toHaveBeenCalledWith(IMAGE_ID, {});
    expect(res.headers.get('accept-ranges')).toBe('bytes');
    expect(res.headers.get('content-type')).toBe('image/png');
    expect(res.headers.get('content-disposition')).toBe("inline; filename*=UTF-8''cat.png");
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(res.headers.get('content-security-policy')).toBe("sandbox; default-src 'none'");
  });

  it('forces any other file to download', async () => {
    const res = await requestApp(`/files/${FILE_ID}`, { attachment: { open: () => okAsync({ kind: 'whole' as const, attachment: fileAttachment, body: stream('<html>') }) } });

    expect(res.headers.get('content-disposition')).toMatch(/^attachment; /);
  });

  it('passes the Range header on and answers one range with 206', async () => {
    const open = vi.fn<AttachmentService['open']>(() => okAsync({ kind: 'part' as const, attachment: videoAttachment, range: { offset: 10, length: 5 }, body: stream('12345') }));

    const res = await requestApp(`/files/${VIDEO_ID}`, { attachment: { open } }, { headers: { range: 'bytes=10-14' } });

    expect(open).toHaveBeenCalledWith(VIDEO_ID, { range: 'bytes=10-14' });
    expect(res.status).toBe(206);
    expect(await res.text()).toBe('12345');
    expect([res.headers.get('content-range'), res.headers.get('content-length'), res.headers.get('content-type'), res.headers.get('content-disposition')]).toEqual([
      'bytes 10-14/40055603',
      '5',
      'video/mp4',
      "inline; filename*=UTF-8''demo.mp4",
    ]);
  });

  it('answers a range past the end with 416', async () => {
    const res = await requestApp(
      `/files/${VIDEO_ID}`,
      { attachment: { open: () => okAsync({ kind: 'unsatisfiable' as const, attachment: videoAttachment }) } },
      { headers: { range: 'bytes=99999999-' } },
    );

    expect(res.status).toBe(416);
    expect(res.headers.get('content-range')).toBe('bytes */40055603');
    expect(res.headers.get('content-security-policy')).toBe("sandbox; default-src 'none'");
  });

  it('passes If-Range on with the range', async () => {
    const open = vi.fn<AttachmentService['open']>(() => okAsync({ kind: 'whole' as const, attachment: videoAttachment, body: stream('all') }));

    const res = await requestApp(`/files/${VIDEO_ID}`, { attachment: { open } }, { headers: { range: 'bytes=0-1', 'if-range': '"other"' } });

    expect(open).toHaveBeenCalledWith(VIDEO_ID, { range: 'bytes=0-1', ifRange: '"other"' });
    expect(res.status).toBe(200);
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
