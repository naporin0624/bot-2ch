import { AttachmentNotFoundError, StorageUnavailableError, UploadsUnavailableError } from '@bot-2ch/domain/errors';
import type { Attachment } from '@bot-2ch/domain/model';
import { err, errAsync, ok, okAsync } from 'neverthrow';
import { describe, expect, it, vi } from 'vitest';
import type { AttachmentRecord, AttachmentRepository, FileStore } from '../../repositories/ports';
import { A1, NOW } from '../write.fixture';
import { DOWNLOAD_URL_TTL_SECONDS, INLINE_IMAGE_MAX_BYTES, createDelivery, toBase64 } from './delivery';
import { streamOf } from './fetcher';
import type { ObjectURLSigner } from './presign';
import type { FrameMaker } from '../../repositories/media';
import { frameKey } from './frame-key';

const image = (bytes: number): Attachment => ({
  id: A1,
  kind: 'image',
  filename: 'a.png',
  mime: 'image/png',
  bytes,
  sha256: 's',
  createdAt: NOW,
  state: { kind: 'attached', attachedAt: NOW },
  width: 2,
  height: 2,
  alt: null,
});
const video: Attachment = {
  id: A1,
  kind: 'video',
  filename: 'v.mp4',
  mime: 'video/mp4',
  bytes: 10,
  sha256: 's',
  createdAt: NOW,
  state: { kind: 'attached', attachedAt: NOW },
  width: null,
  height: null,
};

const attachedRecord = (attachment: Attachment): AttachmentRecord => ({ id: A1, r2Key: `files/${A1}`, lifecycle: { kind: 'attached', attachedAt: NOW }, attachment });

const fakeSigner: ObjectURLSigner = async ({ key, expiresInSeconds }) => `https://r2.example/${key}?ttl=${expiresInSeconds}`;

type SetupOptions = { readonly signer?: ObjectURLSigner | undefined; readonly frames?: FrameMaker | undefined };

const setup = (record: AttachmentRecord | undefined, options: SetupOptions = {}) => {
  const signer = 'signer' in options ? options.signer : fakeSigner;
  const require = vi.fn<AttachmentRepository['require']>((id) => (record === undefined ? errAsync(new AttachmentNotFoundError(id)) : okAsync(record)));
  const get = vi.fn<FileStore['get']>(() => okAsync(streamOf([new Uint8Array([1, 2]), new Uint8Array([3])])));
  const find = vi.fn<FileStore['find']>(() => okAsync(undefined));
  const put = vi.fn<FileStore['put']>(() => okAsync({ sha256: 's', head: new Uint8Array() }));
  const deliver = createDelivery({ attachments: { require }, files: { get, find, put }, signer, frames: options.frames, now: () => NOW });
  return { deliver, get, find, put };
};

const NO_PREVIEW = { kind: 'none' } as const;

describe('createDelivery', () => {
  it('hands a small attached image over inline, as base64 of the whole object', async () => {
    const { deliver, get } = setup(attachedRecord(image(3)));
    expect(await deliver(A1)).toEqual(ok({ kind: 'inline', attachment: image(3), data: btoa(String.fromCharCode(1, 2, 3)) }));
    expect(get).toHaveBeenCalledWith(`files/${A1}`, undefined);
  });

  it('caps inline images at 3 MiB', () => {
    expect(INLINE_IMAGE_MAX_BYTES).toBe(3_145_728);
  });

  it('inlines an image of exactly the cap, and links one byte over it', async () => {
    expect(await setup(attachedRecord(image(INLINE_IMAGE_MAX_BYTES))).deliver(A1)).toEqual(ok(expect.objectContaining({ kind: 'inline' })));
    expect(await setup(attachedRecord(image(INLINE_IMAGE_MAX_BYTES + 1))).deliver(A1)).toEqual(
      ok({
        kind: 'link',
        attachment: image(INLINE_IMAGE_MAX_BYTES + 1),
        url: `https://r2.example/files/${A1}?ttl=${DOWNLOAD_URL_TTL_SECONDS}`,
        expiresAt: NOW + DOWNLOAD_URL_TTL_SECONDS * 1000,
        preview: NO_PREVIEW,
      }),
    );
  });

  it('links a video with a presigned URL that expires in 15 minutes, without reading the object', async () => {
    const { deliver, get } = setup(attachedRecord(video));
    expect(DOWNLOAD_URL_TTL_SECONDS).toBe(900);
    expect(await deliver(A1)).toEqual(ok({ kind: 'link', attachment: video, url: `https://r2.example/files/${A1}?ttl=900`, expiresAt: NOW + 900_000, preview: NO_PREVIEW }));
    expect(get).not.toHaveBeenCalled();
  });

  it('refuses a link when the R2 S3 credentials are not configured', async () => {
    expect(await setup(attachedRecord(video), { signer: undefined }).deliver(A1)).toEqual(err(new UploadsUnavailableError()));
  });

  it.each([
    { name: 'pending', record: { id: A1, r2Key: 'k', lifecycle: { kind: 'pending' as const, expiresAt: NOW + 1, uploadedBy: 'alice' }, attachment: video } },
    { name: 'deleted', record: { id: A1, r2Key: 'k', lifecycle: { kind: 'deleted' as const, deletedAt: NOW, object: 'requested' as const }, attachment: undefined } },
    { name: 'attached without a wire value', record: { id: A1, r2Key: 'k', lifecycle: { kind: 'attached' as const, attachedAt: NOW }, attachment: undefined } },
    { name: 'swept', record: { id: A1, r2Key: 'k', lifecycle: { kind: 'swept' as const, object: 'done' as const }, attachment: undefined } },
  ])('answers not found for a $name attachment (only attached ones are visible)', async ({ record }) => {
    expect(await setup(record as AttachmentRecord).deliver(A1)).toEqual(err(new AttachmentNotFoundError(A1)));
  });

  it('answers not found for an unknown id', async () => {
    expect(await setup(undefined).deliver(A1)).toEqual(err(new AttachmentNotFoundError(A1)));
  });

  it('passes a storage failure through', async () => {
    const { deliver, get } = setup(attachedRecord(image(3)));
    get.mockReturnValueOnce(errAsync(new StorageUnavailableError()));
    expect(await deliver(A1)).toEqual(err(new StorageUnavailableError()));
  });

  it('turns a signer failure into a storage error that keeps the cause', async () => {
    const boom = new Error('boom');
    const failing: ObjectURLSigner = async () => {
      throw boom;
    };
    const result = await setup(attachedRecord(video), { signer: failing }).deliver(A1);
    expect(result).toEqual(err(new StorageUnavailableError()));
    expect(result.mapErr((error) => error.cause)).toEqual(err(boom));
  });

  it('turns an unreadable object into a storage error that keeps the cause', async () => {
    const { deliver, get } = setup(attachedRecord(image(3)));
    const broken = new ReadableStream<Uint8Array>({
      pull: () => {
        throw new Error('torn');
      },
    });
    get.mockReturnValueOnce(okAsync(broken));
    const result = await deliver(A1);
    expect(result).toEqual(err(new StorageUnavailableError()));
    expect(result.mapErr((error) => (error.cause instanceof Error ? error.cause.message : error.cause))).toEqual(err('torn'));
  });
});

describe('createDelivery: video frames (issue #6)', () => {
  const sheet = new Uint8Array([9, 8, 7]);
  const maker = () => vi.fn<FrameMaker>(() => okAsync(streamOf([sheet])));
  const frames = { kind: 'frames', count: 4, data: btoa(String.fromCharCode(9, 8, 7)) } as const;
  const linkWith = (preview: unknown) => ok({ kind: 'link', attachment: video, url: `https://r2.example/files/${A1}?ttl=900`, expiresAt: NOW + 900_000, preview });

  it('reuses a stored sheet without asking Media', async () => {
    const make = maker();
    const { deliver, find, get } = setup(attachedRecord(video), { frames: make });
    find.mockReturnValueOnce(okAsync(streamOf([sheet])));

    expect(await deliver(A1)).toEqual(linkWith(frames));
    expect(find).toHaveBeenCalledWith(frameKey(`files/${A1}`));
    expect(make).not.toHaveBeenCalled();
    expect(get).not.toHaveBeenCalled();
  });

  it('makes a sheet from the video object the first time and stores it under the frame key', async () => {
    const make = maker();
    const { deliver, get, put } = setup(attachedRecord(video), { frames: make });

    expect(await deliver(A1)).toEqual(linkWith(frames));
    expect(get).toHaveBeenCalledWith(`files/${A1}`, undefined);
    expect(make).toHaveBeenCalledOnce();
    expect(put).toHaveBeenCalledWith(frameKey(`files/${A1}`), expect.any(ReadableStream), 3, 'image/jpeg');
    const stored = put.mock.calls[0]?.[1];
    expect(stored === undefined ? undefined : new Uint8Array(await new Response(stored).arrayBuffer())).toEqual(sheet);
  });

  it('still shows a new sheet when storing it fails', async () => {
    const { deliver, put } = setup(attachedRecord(video), { frames: maker() });
    put.mockReturnValueOnce(errAsync(new StorageUnavailableError()));

    expect(await deliver(A1)).toEqual(linkWith(frames));
  });

  it.each([
    { name: 'reading the stored sheet fails', fail: 'find' },
    { name: 'reading the video fails', fail: 'get' },
    { name: 'Media fails', fail: 'make' },
  ])('falls back to the link alone when $name', async ({ fail }) => {
    const make = maker();
    const { deliver, find, get } = setup(attachedRecord(video), { frames: make });
    if (fail === 'find') find.mockReturnValueOnce(errAsync(new StorageUnavailableError()));
    if (fail === 'get') get.mockReturnValueOnce(errAsync(new StorageUnavailableError()));
    if (fail === 'make') make.mockReturnValueOnce(errAsync(new StorageUnavailableError()));

    expect(await deliver(A1)).toEqual(linkWith(NO_PREVIEW));
  });

  it('leaves out a sheet over the inline image cap, and does not store it', async () => {
    const big = new Uint8Array(INLINE_IMAGE_MAX_BYTES + 1);
    const { deliver, put } = setup(attachedRecord(video), { frames: vi.fn<FrameMaker>(() => okAsync(streamOf([big]))) });

    expect(await deliver(A1)).toEqual(linkWith(NO_PREVIEW));
    expect(put).not.toHaveBeenCalled();
  });

  it('shows a sheet of exactly the cap', async () => {
    const edge = new Uint8Array(INLINE_IMAGE_MAX_BYTES);
    const { deliver, put } = setup(attachedRecord(video), { frames: vi.fn<FrameMaker>(() => okAsync(streamOf([edge]))) });

    expect(await deliver(A1)).toEqual(linkWith({ kind: 'frames', count: 4, data: toBase64(edge) }));
    expect(put).toHaveBeenCalledWith(frameKey(`files/${A1}`), expect.any(ReadableStream), INLINE_IMAGE_MAX_BYTES, 'image/jpeg');
  });

  it('answers with the link alone without the MEDIA binding (and reads nothing)', async () => {
    const { deliver, find, get } = setup(attachedRecord(video), { frames: undefined });

    expect(await deliver(A1)).toEqual(linkWith(NO_PREVIEW));
    expect(find).not.toHaveBeenCalled();
    expect(get).not.toHaveBeenCalled();
  });

  it('makes no frames for a file or a large image', async () => {
    const make = maker();
    const file: Attachment = { ...video, kind: 'file', mime: 'application/zip' } as Attachment;
    for (const attachment of [file, image(INLINE_IMAGE_MAX_BYTES + 1)]) {
      const { deliver, find } = setup(attachedRecord(attachment), { frames: make });
      expect(await deliver(A1)).toEqual(ok(expect.objectContaining({ kind: 'link', preview: NO_PREVIEW })));
      expect(find).not.toHaveBeenCalled();
    }
    expect(make).not.toHaveBeenCalled();
  });

  it('does not make frames when the link itself is refused', async () => {
    const make = maker();
    expect(await setup(attachedRecord(video), { signer: undefined, frames: make }).deliver(A1)).toEqual(err(new UploadsUnavailableError()));
    expect(make).not.toHaveBeenCalled();
  });
});

describe('toBase64', () => {
  it('encodes an inline-cap-sized image (over one 0x8000 chunk boundary) exactly like Buffer', () => {
    const bytes = Uint8Array.from({ length: INLINE_IMAGE_MAX_BYTES + 7 }, (_, index) => (index * 131 + 7) % 256);
    expect(toBase64(bytes)).toBe(Buffer.from(bytes).toString('base64'));
  });

  it.each([0, 1, 0x7fff, 0x8000, 0x8001])('encodes %i bytes exactly like Buffer', (length) => {
    const bytes = Uint8Array.from({ length }, (_, index) => (index * 31) % 256);
    expect(toBase64(bytes)).toBe(Buffer.from(bytes).toString('base64'));
  });
});
