import { AttachmentGoneError, AttachmentMaskedError, AttachmentNotFoundError, StorageUnavailableError, UploadsUnavailableError } from '@bot-2ch/domain/errors';
import type { Attachment } from '@bot-2ch/domain/model';
import { ResultAsync, err, errAsync, ok, okAsync } from 'neverthrow';
import { describe, expect, it, vi } from 'vitest';
import type { AttachmentRecord, AttachmentRepository, FileStore } from '../../repositories/ports';
import { A1, NOW } from '../write.fixture';
import { DOWNLOAD_URL_TTL_SECONDS, INLINE_IMAGE_MAX_BYTES, createDelivery, toBase64 } from './delivery';
import { streamOf } from './fetcher';
import type { ObjectURLSigner } from './presign';
import type { FrameMaker } from '../../repositories/media';
import { MEDIA_INPUT_LIMIT_BYTES } from '../../repositories/media';
import { FRAME_CLAIM_TTL_MS, FRAME_FAILURE_RETRY_MS, FRAME_MAX_ATTEMPTS, FRAME_SHEET_MAX_BYTES } from '@bot-2ch/domain/frame-sheet';
import { frameKeys } from '@bot-2ch/domain/frame-sheet';

const image = (bytes: number): Attachment => ({
  id: A1,
  kind: 'image',
  filename: 'a.png',
  mime: 'image/png',
  masked: false,
  bytes,
  sha256: 's',
  createdAt: NOW,
  retainUntil: null,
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
  masked: false,
  bytes: 10,
  sha256: 's',
  createdAt: NOW,
  retainUntil: null,
  state: { kind: 'attached', attachedAt: NOW },
  width: null,
  height: null,
};

const attachedRecord = (attachment: Attachment): AttachmentRecord => ({ id: A1, r2Key: `files/${A1}`, lifecycle: { kind: 'attached', attachedAt: NOW, retainUntil: null }, attachment });

const fakeSigner: ObjectURLSigner = async ({ key, expiresInSeconds }) => `https://r2.example/${key}?ttl=${expiresInSeconds}`;

/** An R2 object in the fake store: its bytes, upload time and custom metadata. */
type Stored = { readonly bytes: Uint8Array; readonly uploadedAt: number; readonly metadata: Readonly<Record<string, string>> };

const object = (bytes: Uint8Array, uploadedAt = NOW, metadata: Readonly<Record<string, string>> = {}): Stored => ({ bytes, uploadedAt, metadata });

type SetupOptions = {
  readonly signer?: ObjectURLSigner | undefined;
  readonly frames?: FrameMaker | undefined;
  readonly stored?: ReadonlyMap<string, Stored>;
  readonly now?: number;
};

const setup = (record: AttachmentRecord | undefined, options: SetupOptions = {}) => {
  const signer = 'signer' in options ? options.signer : fakeSigner;
  let now = options.now ?? NOW;
  let objects = new Map(options.stored ?? []);
  let deferred: readonly Promise<unknown>[] = [];
  const write = (key: string, stored: Stored) => {
    objects = new Map([...objects, [key, stored]]);
  };
  const require = vi.fn<AttachmentRepository['require']>((id) => (record === undefined ? errAsync(new AttachmentNotFoundError(id)) : okAsync(record)));
  const get = vi.fn<FileStore['get']>(() => okAsync(streamOf([new Uint8Array([1, 2]), new Uint8Array([3])])));
  const find = vi.fn<FileStore['find']>((key) => {
    const found = objects.get(key);
    return okAsync(found === undefined ? undefined : streamOf([found.bytes]));
  });
  const head = vi.fn<FileStore['head']>((key) => {
    const found = objects.get(key);
    return okAsync(found === undefined ? undefined : { uploadedAt: found.uploadedAt, metadata: found.metadata });
  });
  const put = vi.fn<FileStore['put']>((key, body) =>
    ResultAsync.fromSafePromise(new Response(body).arrayBuffer()).map((buffer) => {
      write(key, object(new Uint8Array(buffer), now));
      return { sha256: 's', head: new Uint8Array() };
    }),
  );
  const mark = vi.fn<FileStore['mark']>((key, metadata) => {
    write(key, object(new Uint8Array([1]), now, metadata));
    return okAsync(undefined);
  });
  const claim = vi.fn<FileStore['claim']>((key, at, staleAfterMs) => {
    const held = objects.get(key);
    if (held !== undefined && at - held.uploadedAt < staleAfterMs) return okAsync({ kind: 'held' as const });
    const attempt = held === undefined ? 1 : Number(held.metadata['attempt'] ?? '1') + 1;
    write(key, object(new Uint8Array(), at, { attempt: String(attempt) }));
    return okAsync({ kind: 'won' as const, attempt });
  });
  const remove = vi.fn<FileStore['delete']>((key) => {
    objects = new Map([...objects].filter(([stored]) => stored !== key));
    return okAsync(undefined);
  });
  const defer = vi.fn<(promise: Promise<unknown>) => void>((promise) => {
    deferred = [...deferred, promise];
  });
  const settle = async () => {
    for (const promise of deferred) await promise;
    deferred = [];
  };
  const deliver = createDelivery({ attachments: { require }, files: { get, find, head, put, mark, claim, delete: remove }, signer, frames: options.frames, now: () => now, defer });
  const advance = (ms: number) => {
    now = now + ms;
  };
  return { deliver, advance, get, find, head, put, mark, claim, remove, defer, settle, stored: () => objects };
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
    { name: 'pending', record: { id: A1, r2Key: 'k', lifecycle: { kind: 'pending' as const, expiresAt: NOW + 1, uploadedBy: 'alice', retainUntil: null }, attachment: video } },
    { name: 'deleted', record: { id: A1, r2Key: 'k', lifecycle: { kind: 'deleted' as const, deletedAt: NOW, object: 'requested' as const }, attachment: undefined } },
    { name: 'attached without a wire value', record: { id: A1, r2Key: 'k', lifecycle: { kind: 'attached' as const, attachedAt: NOW, retainUntil: null }, attachment: undefined } },
    { name: 'swept', record: { id: A1, r2Key: 'k', lifecycle: { kind: 'swept' as const, object: 'done' as const }, attachment: undefined } },
  ])('answers not found for a $name attachment (only attached ones are visible)', async ({ record }) => {
    expect(await setup(record as AttachmentRecord).deliver(A1)).toEqual(err(new AttachmentNotFoundError(A1)));
  });

  it('answers not found for an unknown id', async () => {
    expect(await setup(undefined).deliver(A1)).toEqual(err(new AttachmentNotFoundError(A1)));
  });

  it('answers gone, with when, for a file whose retention ran out: nothing is read or signed', async () => {
    const goneAt = NOW + 9;
    const retired: AttachmentRecord = {
      id: A1,
      r2Key: `files/${A1}`,
      lifecycle: { kind: 'retired', retiredAt: goneAt, object: 'done' },
      attachment: { ...video, retainUntil: NOW + 5, state: { kind: 'gone', goneAt } },
    };
    const signer = vi.fn<ObjectURLSigner>(fakeSigner);
    const { deliver, get, find } = setup(retired, { signer });
    expect(await deliver(A1)).toEqual(err(new AttachmentGoneError(A1, goneAt)));
    expect([get.mock.calls, find.mock.calls, signer.mock.calls]).toEqual([[], [], []]);
  });

  it.each([
    ['image', { ...image(3), masked: true }],
    ['video', { ...video, masked: true }],
  ])('refuses a masked %s before it reads, signs or draws anything', async (_name, attachment) => {
    const signer = vi.fn<ObjectURLSigner>(fakeSigner);
    const { deliver, get, find } = setup(attachedRecord(attachment), { signer });

    expect(await deliver(A1)).toEqual(err(new AttachmentMaskedError(A1)));
    expect([get.mock.calls, find.mock.calls, signer.mock.calls]).toEqual([[], [], []]);
  });

  it('answers gone while R2 still has to drop the retired object', async () => {
    const retired: AttachmentRecord = { id: A1, r2Key: 'k', lifecycle: { kind: 'retired', retiredAt: NOW, object: 'requested' }, attachment: undefined };
    expect(await setup(retired).deliver(A1)).toEqual(err(new AttachmentGoneError(A1, NOW)));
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

describe('createDelivery: video frames (issue #6, specs/video-frames.qnt)', () => {
  const KEYS = frameKeys(`files/${A1}`);
  const VIDEO = `files/${A1}`;
  const sheet = new Uint8Array([9, 8, 7]);
  const maker = (out: Uint8Array = sheet) => vi.fn<FrameMaker>(() => okAsync(streamOf([out])));
  const withVideo = new Map([[VIDEO, object(new Uint8Array([0, 0, 0, 24]))]]);
  const plus = (...entries: readonly (readonly [string, Stored])[]) => new Map([...withVideo, ...entries]);
  const linkWith = (preview: unknown) => ok({ kind: 'link', attachment: video, url: `https://r2.example/files/${A1}?ttl=900`, expiresAt: NOW + 900_000, preview });
  const FRAMES = { kind: 'frames', count: 4, data: btoa(String.fromCharCode(9, 8, 7)) } as const;
  const PENDING = { kind: 'pending' } as const;
  const silence = () => vi.spyOn(console, 'error').mockImplementation(() => undefined);
  const quiet = () => vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  const marker = (reason: string, uploadedAt = NOW) => [KEYS.marker, object(new Uint8Array([1]), uploadedAt, { reason })] as const;
  const claimOf = (attempt: number, uploadedAt: number) => [KEYS.making, object(new Uint8Array(), uploadedAt, { attempt: String(attempt) })] as const;

  it('shows a stored sheet without asking Media or deferring anything', async () => {
    const make = maker();
    const { deliver, defer } = setup(attachedRecord(video), { frames: make, stored: plus([KEYS.sheet, object(sheet)]) });

    expect(await deliver(A1)).toEqual(linkWith(FRAMES));
    expect(make).not.toHaveBeenCalled();
    expect(defer).not.toHaveBeenCalled();
  });

  it.each(['media', 'died', 'oversize'])('answers no frames while a fresh %s marker blocks (Media is not asked)', async (reason) => {
    const make = maker();
    const { deliver, defer } = setup(attachedRecord(video), { frames: make, stored: plus(marker(reason)) });

    expect(await deliver(A1)).toEqual(linkWith(NO_PREVIEW));
    expect(make).not.toHaveBeenCalled();
    expect(defer).not.toHaveBeenCalled();
  });

  it('keeps an oversize marker forever, but tries again after a media or died marker gets a day old', async () => {
    const old = NOW - FRAME_FAILURE_RETRY_MS;
    expect(await setup(attachedRecord(video), { frames: maker(), stored: plus(marker('oversize', old)) }).deliver(A1)).toEqual(linkWith(NO_PREVIEW));
    for (const reason of ['media', 'died']) {
      const { deliver, defer } = setup(attachedRecord(video), { frames: maker(), stored: plus(marker(reason, old)) });
      expect(await deliver(A1)).toEqual(linkWith(PENDING));
      expect(defer).toHaveBeenCalledOnce();
    }
  });

  it('answers pending the first time and makes the sheet after the response, then shows it', async () => {
    const make = maker();
    const { deliver, defer, settle, stored, put, claim } = setup(attachedRecord(video), { frames: make, stored: withVideo });

    expect(await deliver(A1)).toEqual(linkWith(PENDING));
    expect(defer).toHaveBeenCalledOnce();
    expect(claim).toHaveBeenCalledWith(KEYS.making, NOW, FRAME_CLAIM_TTL_MS);
    await settle();

    expect(make).toHaveBeenCalledOnce();
    expect(stored().get(KEYS.sheet)?.bytes).toEqual(sheet);
    expect(put).toHaveBeenCalledWith(KEYS.sheet, expect.any(ReadableStream), 3, 'image/jpeg');
    expect(stored().has(KEYS.marker)).toBe(false);
    expect(stored().has(KEYS.making)).toBe(false);
    expect(await deliver(A1)).toEqual(linkWith(FRAMES));
    expect(make).toHaveBeenCalledOnce();
  });

  it('does not wait for Media: the fetch answers pending while the make is still running', async () => {
    const hanging = vi.fn<FrameMaker>(() => ResultAsync.fromSafePromise(new Promise<ReadableStream<Uint8Array>>(() => undefined)));
    const { deliver, defer } = setup(attachedRecord(video), { frames: hanging, stored: withVideo });

    expect(await deliver(A1)).toEqual(linkWith(PENDING));
    expect(defer).toHaveBeenCalledOnce();
  });

  it('asks Media once when two first fetches race: the loser of the claim answers pending and starts nothing', async () => {
    const make = maker();
    const { deliver, defer, settle } = setup(attachedRecord(video), { frames: make, stored: withVideo });

    const [first, second] = [deliver(A1), deliver(A1)];
    expect([await first, await second]).toEqual([linkWith(PENDING), linkWith(PENDING)]);
    expect(defer).toHaveBeenCalledOnce();
    await settle();

    expect(make).toHaveBeenCalledOnce();
  });

  it('answers pending without starting a make while another fetch holds a fresh claim', async () => {
    const make = maker();
    const { deliver, defer } = setup(attachedRecord(video), { frames: make, stored: plus(claimOf(1, NOW - FRAME_CLAIM_TTL_MS + 1)) });

    expect(await deliver(A1)).toEqual(linkWith(PENDING));
    expect(defer).not.toHaveBeenCalled();
    expect(make).not.toHaveBeenCalled();
  });

  it("takes over a dead make's claim as the next attempt, warns about it, and makes the sheet", async () => {
    const warned = quiet();
    const make = maker();
    const { deliver, settle } = setup(attachedRecord(video), { frames: make, stored: plus(claimOf(2, NOW - FRAME_CLAIM_TTL_MS)) });

    expect(await deliver(A1)).toEqual(linkWith(PENDING));
    await settle();

    expect(warned).toHaveBeenCalledWith('[attachment] frames: previous make left its claim', A1, FRAME_MAX_ATTEMPTS);
    expect(make).toHaveBeenCalledOnce();
    warned.mockRestore();
  });

  it('gives up past the attempt cap: saves a died marker, releases the claim, and answers no frames (not pending forever)', async () => {
    const warned = quiet();
    const make = maker();
    const { deliver, settle, stored, mark } = setup(attachedRecord(video), { frames: make, stored: plus(claimOf(FRAME_MAX_ATTEMPTS, NOW - FRAME_CLAIM_TTL_MS)) });

    expect(await deliver(A1)).toEqual(linkWith(NO_PREVIEW));
    await settle();

    expect(make).not.toHaveBeenCalled();
    expect(mark).toHaveBeenCalledWith(KEYS.marker, { reason: 'died' });
    expect(stored().has(KEYS.making)).toBe(false);
    expect(await deliver(A1)).toEqual(linkWith(NO_PREVIEW));
    warned.mockRestore();
  });

  it('answers no frames when the claim cannot be written, and logs it as an R2 claim failure', async () => {
    const logged = silence();
    const { deliver, claim, defer } = setup(attachedRecord(video), { frames: maker(), stored: withVideo });
    claim.mockReturnValueOnce(errAsync(new StorageUnavailableError()));

    expect(await deliver(A1)).toEqual(linkWith(NO_PREVIEW));
    expect(defer).not.toHaveBeenCalled();
    expect(logged).toHaveBeenCalledWith('[attachment] frames: R2 claim failed', A1, undefined);
    logged.mockRestore();
  });

  it('keeps the claim when the make stops before Media, so the attempt count survives until its TTL', async () => {
    const { deliver, settle, stored, claim } = setup(attachedRecord(video), { frames: maker() });

    await deliver(A1);
    await settle();

    expect(claim).toHaveBeenCalledOnce();
    expect(stored().get(KEYS.making)?.metadata).toEqual({ attempt: '1' });
  });

  it('logs a failed release of the claim (its TTL frees it later)', async () => {
    const logged = silence();
    const { deliver, settle, remove } = setup(attachedRecord(video), { frames: maker(), stored: withVideo });
    remove.mockReturnValue(errAsync(new StorageUnavailableError()));

    await deliver(A1);
    await settle();

    expect(logged).toHaveBeenCalledWith('[attachment] frames: R2 release failed', A1, undefined);
    logged.mockRestore();
  });

  it('records a Media failure as a retryable media marker, and logs it as a Media failure with its cause', async () => {
    const logged = silence();
    const cause = new Error('codec');
    const make = vi.fn<FrameMaker>(() => errAsync(new StorageUnavailableError({ cause })));
    const { deliver, settle, stored, mark } = setup(attachedRecord(video), { frames: make, stored: withVideo });

    await deliver(A1);
    await settle();

    expect(mark).toHaveBeenCalledWith(KEYS.marker, { reason: 'media' });
    expect(stored().has(KEYS.sheet)).toBe(false);
    expect(stored().has(KEYS.making)).toBe(false);
    expect(logged).toHaveBeenCalledWith('[attachment] frames: Media failed', A1, cause);
    expect(await deliver(A1)).toEqual(linkWith(NO_PREVIEW));
    expect(make).toHaveBeenCalledOnce();
    logged.mockRestore();
  });

  it('records a sheet over the cap as a permanent oversize marker and logs its size', async () => {
    const warned = quiet();
    const big = new Uint8Array(FRAME_SHEET_MAX_BYTES + 1);
    const { deliver, settle, stored, mark } = setup(attachedRecord(video), { frames: maker(big), stored: withVideo });

    await deliver(A1);
    await settle();

    expect(mark).toHaveBeenCalledWith(KEYS.marker, { reason: 'oversize' });
    expect(stored().has(KEYS.sheet)).toBe(false);
    expect(warned).toHaveBeenCalledWith('[attachment] frames: sheet over the cap', A1, FRAME_SHEET_MAX_BYTES + 1);
    warned.mockRestore();
  });

  it('stores a sheet of exactly the cap', async () => {
    const edge = new Uint8Array(FRAME_SHEET_MAX_BYTES);
    const { deliver, settle, stored } = setup(attachedRecord(video), { frames: maker(edge), stored: withVideo });

    await deliver(A1);
    await settle();

    expect(stored().get(KEYS.sheet)?.bytes.length).toBe(FRAME_SHEET_MAX_BYTES);
  });

  it('records nothing and logs nothing when the video is already gone (a purge raced the fetch)', async () => {
    const logged = silence();
    const make = maker();
    const { deliver, settle, stored } = setup(attachedRecord(video), { frames: make });

    await deliver(A1);
    await settle();

    expect(make).not.toHaveBeenCalled();
    expect([...stored().keys()]).toEqual([KEYS.making]);
    expect(logged).not.toHaveBeenCalled();
    logged.mockRestore();
  });

  it('records nothing when reading the video fails, and logs it as an R2 failure', async () => {
    const logged = silence();
    const make = maker();
    const { deliver, settle, find, stored } = setup(attachedRecord(video), { frames: make, stored: withVideo });
    find.mockImplementation((key) => (key === VIDEO ? errAsync(new StorageUnavailableError()) : okAsync(undefined)));

    await deliver(A1);
    await settle();

    expect(make).not.toHaveBeenCalled();
    expect(stored().has(KEYS.marker)).toBe(false);
    expect(logged).toHaveBeenCalledWith('[attachment] frames: R2 read failed', A1, undefined);
    logged.mockRestore();
  });

  it.each([
    ['the sheet', (made: Uint8Array) => maker(made), 'put'],
    ['the marker', () => vi.fn<FrameMaker>(() => errAsync(new StorageUnavailableError())), 'mark'],
  ] as const)('logs a failed save of %s as an R2 failure', async (_name, makerOf, failing) => {
    const logged = silence();
    const { deliver, settle, put, mark, stored } = setup(attachedRecord(video), { frames: makerOf(sheet), stored: withVideo });
    if (failing === 'put') put.mockReturnValue(errAsync(new StorageUnavailableError()));
    if (failing === 'mark') mark.mockReturnValue(errAsync(new StorageUnavailableError()));

    await deliver(A1);
    await settle();

    expect(logged).toHaveBeenCalledWith('[attachment] frames: R2 save failed', A1, undefined);
    expect(stored().get(KEYS.making)?.metadata).toEqual({ attempt: '1' });
    logged.mockRestore();
  });

  it('counts a make whose sheet could not be saved: the attempts end although nothing is ever saved', async () => {
    const logged = silence();
    const warned = quiet();
    const make = maker(sheet);
    const { deliver, settle, put, mark, advance } = setup(attachedRecord(video), { frames: make, stored: withVideo });
    put.mockReturnValue(errAsync(new StorageUnavailableError()));
    mark.mockReturnValue(errAsync(new StorageUnavailableError()));

    for (const _ of Array.from({ length: 6 })) {
      await deliver(A1);
      await settle();
      advance(FRAME_CLAIM_TTL_MS);
    }

    expect(make).toHaveBeenCalledTimes(FRAME_MAX_ATTEMPTS);
    logged.mockRestore();
    warned.mockRestore();
  });

  it('answers no frames and defers nothing when reading the stored sheet fails', async () => {
    const logged = silence();
    const { deliver, find, defer } = setup(attachedRecord(video), { frames: maker() });
    find.mockReturnValueOnce(errAsync(new StorageUnavailableError()));

    expect(await deliver(A1)).toEqual(linkWith(NO_PREVIEW));
    expect(defer).not.toHaveBeenCalled();
    expect(logged).toHaveBeenCalledWith('[attachment] frames: R2 read failed', A1, undefined);
    logged.mockRestore();
  });

  it('answers no frames when checking the marker fails', async () => {
    const logged = silence();
    const { deliver, head, defer } = setup(attachedRecord(video), { frames: maker() });
    head.mockReturnValueOnce(errAsync(new StorageUnavailableError()));

    expect(await deliver(A1)).toEqual(linkWith(NO_PREVIEW));
    expect(defer).not.toHaveBeenCalled();
    logged.mockRestore();
  });

  it('answers with the link alone without the MEDIA binding (and reads nothing)', async () => {
    const { deliver, find, head } = setup(attachedRecord(video), { frames: undefined });

    expect(await deliver(A1)).toEqual(linkWith(NO_PREVIEW));
    expect(find).not.toHaveBeenCalled();
    expect(head).not.toHaveBeenCalled();
  });

  it('makes frames only for an MP4 video', async () => {
    const make = maker();
    const webm: Attachment = { ...video, mime: 'video/webm' };
    const file: Attachment = { ...video, kind: 'file', mime: 'video/mp4' } as Attachment;
    for (const attachment of [webm, file, image(INLINE_IMAGE_MAX_BYTES + 1)]) {
      const { deliver, find, defer } = setup(attachedRecord(attachment), { frames: make });
      expect(await deliver(A1)).toEqual(ok(expect.objectContaining({ kind: 'link', preview: NO_PREVIEW })));
      expect(find).not.toHaveBeenCalled();
      expect(defer).not.toHaveBeenCalled();
    }
    expect(make).not.toHaveBeenCalled();
  });

  describe('Media Transformations take inputs under 100 MB', () => {
    const sized = (bytes: number): Attachment => ({ ...video, bytes });

    it('pins the limit at 100 MB, read as decimal (the smaller reading)', () => {
      expect(MEDIA_INPUT_LIMIT_BYTES).toBe(100_000_000);
    });

    it('makes frames of an MP4 one byte under the limit', async () => {
      const make = maker();
      const { deliver, defer, settle } = setup(attachedRecord(sized(MEDIA_INPUT_LIMIT_BYTES - 1)), { frames: make, stored: withVideo });

      expect(await deliver(A1)).toEqual(ok(expect.objectContaining({ preview: PENDING })));
      expect(defer).toHaveBeenCalledOnce();
      await settle();
      expect(make).toHaveBeenCalledOnce();
    });

    it('skips the preview of an MP4 at the limit: Media, R2 and the retry marker are never touched', async () => {
      const make = maker();
      const { deliver, find, head, claim, mark, put, defer } = setup(attachedRecord(sized(MEDIA_INPUT_LIMIT_BYTES)), { frames: make, stored: withVideo });

      expect(await deliver(A1)).toEqual(ok(expect.objectContaining({ preview: { kind: 'tooLarge', limitBytes: MEDIA_INPUT_LIMIT_BYTES } })));
      for (const port of [make, find, head, claim, mark, put, defer]) expect(port).not.toHaveBeenCalled();
    });

    it('says nothing about the size without the MEDIA binding, or for a video Media does not take', async () => {
      for (const [attachment, frames] of [
        [sized(MEDIA_INPUT_LIMIT_BYTES), undefined],
        [{ ...sized(MEDIA_INPUT_LIMIT_BYTES), mime: 'video/webm' }, maker()],
      ] as const) {
        expect(await setup(attachedRecord(attachment), { frames }).deliver(A1)).toEqual(ok(expect.objectContaining({ preview: NO_PREVIEW })));
      }
    });
  });

  it('does not start a make when the link itself is refused', async () => {
    const { deliver, defer } = setup(attachedRecord(video), { signer: undefined, frames: maker() });
    expect(await deliver(A1)).toEqual(err(new UploadsUnavailableError()));
    expect(defer).not.toHaveBeenCalled();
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
