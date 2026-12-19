import {
  AttachmentDeniedError,
  AttachmentNotFoundError,
  AttachmentTooLargeError,
  PrincipalBannedError,
  StorageUnavailableError,
  UploadsUnavailableError,
  ValidationError,
} from '@bot-2ch/domain/errors';
import { ATTACHMENT_TTL_MS } from '@bot-2ch/domain/limits';
import { err, errAsync, ok, okAsync, ResultAsync } from 'neverthrow';
import { describe, expect, it, vi } from 'vitest';
import type { FileStore } from '../../repositories/ports';
import type { WriteGuard } from '../moderation/write-guard';
import { A1, ALICE, fakeAttachments, NOW, pendingAttachment } from '../write.fixture';
import { createAttachmentService, decodeBase64, fileKey, toAttachment } from './index';
import type { AttachmentServiceDeps } from './index';
import type { FetchPorts } from './fetcher';
import type { PresignedUploads } from './presigned';

const PNG_HEAD = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 0, 4, 0, 0, 0, 3]);
const LIMITS = { maxImageBytes: 100, maxAttachmentBytes: 200, denylist: ['exe'] };
const base64Of = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));

const setup = (guard: WriteGuard = () => okAsync(undefined)) => {
  let deferred: readonly Promise<unknown>[] = [];
  let written: readonly Uint8Array[] = [];
  const attachments = fakeAttachments();
  // The fake store drops the bytes and reports a PNG head and a fixed hash.
  const files = {
    put: vi.fn<FileStore['put']>((_key, body) =>
      ResultAsync.fromSafePromise(new Response(body).arrayBuffer()).map((buffer) => {
        written = [...written, new Uint8Array(buffer)];
        return { sha256: 'hash', head: PNG_HEAD };
      }),
    ),
    putCapped: vi.fn<FileStore['putCapped']>((_key, body) =>
      ResultAsync.fromSafePromise(new Response(body).arrayBuffer()).map((buffer) => {
        written = [...written, new Uint8Array(buffer)];
        return { kind: 'stored' as const, stored: { sha256: 'hash', head: PNG_HEAD }, bytes: buffer.byteLength };
      }),
    ),
    get: vi.fn<FileStore['get']>(() => okAsync(new ReadableStream())),
    find: vi.fn<FileStore['find']>(() => okAsync(undefined)),
    head: vi.fn<FileStore['head']>(() => okAsync(undefined)),
    mark: vi.fn<FileStore['mark']>(() => okAsync(undefined)),
    claim: vi.fn<FileStore['claim']>(() => okAsync({ kind: 'won' as const, attempt: 1 })),
    delete: vi.fn<FileStore['delete']>(() => okAsync(undefined)),
  };
  const request = vi.fn<FetchPorts['request']>(async () => new Response(PNG_HEAD, { headers: { 'content-length': String(PNG_HEAD.length) } }));
  const presigned = {
    issue: vi.fn<PresignedUploads['issue']>(() => errAsync(new UploadsUnavailableError())),
    complete: vi.fn<PresignedUploads['complete']>(() => errAsync(new StorageUnavailableError())),
  };
  const sweep = vi.fn<(now: number) => ReturnType<FileStore['delete']>>(() => okAsync(undefined));
  const deliver = vi.fn<AttachmentServiceDeps['deliver']>(() => errAsync(new UploadsUnavailableError()));
  const service = createAttachmentService({
    attachments,
    files,
    fetch: { resolve: async () => ['93.184.216.34'], request, timeoutMs: 1000 },
    guard,
    limits: LIMITS,
    newID: () => A1,
    now: () => NOW,
    defer: (promise) => {
      deferred = [...deferred, promise];
    },
    sweep,
    presigned,
    deliver,
  });
  return { service, attachments, files, request, sweep, presigned, deliver, deferred: () => deferred, written: () => written };
};

const image = {
  id: A1,
  kind: 'image',
  filename: 'cat.png',
  mime: 'image/png',
  bytes: PNG_HEAD.length,
  sha256: 'hash',
  createdAt: NOW,
  state: { kind: 'pending', expiresAt: NOW + ATTACHMENT_TTL_MS },
  width: 4,
  height: 3,
  alt: 'a cat',
};

describe('toAttachment (video)', () => {
  const u32 = (value: number) => [(value >>> 24) & 0xff, (value >>> 16) & 0xff, (value >>> 8) & 0xff, value & 0xff];
  const box = (type: string, body: readonly number[]) => [...u32(8 + body.length), ...Array.from(type, (char) => char.charCodeAt(0)), ...body];
  const identity = [0x0001_0000, 0, 0, 0, 0x0001_0000, 0, 0, 0, 0x4000_0000].flatMap(u32);
  const tkhd = box('tkhd', [0, 0, 0, 7, ...Array.from({ length: 36 }, () => 0), ...identity, ...u32(640 * 65_536), ...u32(360 * 65_536)]);
  const faststart = Uint8Array.from(box('moov', box('trak', tkhd)));
  const upload = { filename: 'demo.mp4', bytes: 500, alt: 'ignored', now: NOW };
  const base = { id: A1, filename: 'demo.mp4', bytes: 500, sha256: 'h', createdAt: NOW, state: { kind: 'pending', expiresAt: NOW + ATTACHMENT_TTL_MS } };

  it('keeps the size of a faststart MP4', () => {
    expect(toAttachment(A1, { kind: 'video', mime: 'video/mp4' }, { sha256: 'h', head: faststart }, upload)).toEqual({ ...base, kind: 'video', mime: 'video/mp4', width: 640, height: 360 });
  });

  it('keeps any other file as a file, without a size', () => {
    expect(toAttachment(A1, { kind: 'file', mime: 'application/pdf' }, { sha256: 'h', head: faststart }, upload)).toEqual({ ...base, kind: 'file', mime: 'application/pdf' });
  });

  it('leaves the size unknown when the head does not hold it', () => {
    expect(toAttachment(A1, { kind: 'video', mime: 'video/webm' }, { sha256: 'h', head: faststart }, upload)).toEqual({ ...base, kind: 'video', mime: 'video/webm', width: null, height: null });
  });
});

describe('decodeBase64', () => {
  it('decodes and refuses non-base64', () => {
    expect(decodeBase64('AQID')).toEqual(ok(new Uint8Array([1, 2, 3])));
    expect(decodeBase64('***')).toEqual(err(new ValidationError([{ path: 'base64', message: 'must be base64' }])));
  });
});

describe('attachment.upload', () => {
  it('stores a base64 image under files/{id} and records it as pending', async () => {
    const { service, files, attachments, written } = setup();

    expect(await service.upload(ALICE, { source: { kind: 'base64', data: base64Of(PNG_HEAD) }, filename: '../cat.png', alt: 'a cat' })).toEqual(ok(image));
    expect(written()).toEqual([PNG_HEAD]);
    expect(files.put).toHaveBeenCalledWith(fileKey(A1), expect.any(ReadableStream), PNG_HEAD.length, 'application/octet-stream');
    expect(attachments.insert).toHaveBeenCalledWith({ attachment: image, r2Key: 'files/01JFZ8Y3X5K7M9N0P1Q2R3S4A1', uploadedBy: ALICE });
  });

  it('fetches a url source and stores what came back', async () => {
    const { service, request } = setup();

    expect((await service.upload(ALICE, { source: { kind: 'url', url: 'https://example.com/cat.png' }, filename: 'cat.png' })).map((value) => [value.kind, value.bytes])).toEqual(
      ok(['image', PNG_HEAD.length]),
    );
    expect(request.mock.calls[0]?.[0].href).toBe('https://example.com/cat.png');
  });

  it('keeps an image without alt text as alt null', async () => {
    const { service } = setup();

    expect((await service.upload(ALICE, { source: { kind: 'base64', data: base64Of(PNG_HEAD) }, filename: 'cat.png' })).map((value) => value.kind === 'image' && value.alt)).toEqual(ok(null));
  });

  it('keeps an image whose size cannot be read as a file of the same type', async () => {
    const { service, files } = setup();
    files.put.mockReturnValue(okAsync({ sha256: 'hash', head: PNG_HEAD.subarray(0, 16) }));

    expect((await service.upload(ALICE, { source: { kind: 'base64', data: base64Of(PNG_HEAD) }, filename: 'cat.png', alt: 'x' })).map((value) => [value.kind, value.mime, 'alt' in value])).toEqual(
      ok(['file', 'image/png', false]),
    );
  });

  it('refuses a denylisted name before reading anything', async () => {
    const { service, request, files } = setup();

    expect(await service.upload(ALICE, { source: { kind: 'url', url: 'https://example.com/x' }, filename: 'run.EXE' })).toEqual(err(new AttachmentDeniedError('denylisted-extension')));
    expect(request).not.toHaveBeenCalled();
    expect(files.put).not.toHaveBeenCalled();
  });

  it('refuses executable content after storing it, and deletes the object', async () => {
    const { service, files, attachments, deferred } = setup();
    files.put.mockReturnValue(okAsync({ sha256: 'hash', head: new TextEncoder().encode('MZ\u0090') }));

    expect(await service.upload(ALICE, { source: { kind: 'base64', data: 'TVqQ' }, filename: 'notes.txt' })).toEqual(err(new AttachmentDeniedError('denylisted-content')));
    await Promise.allSettled(deferred());
    expect(files.delete).toHaveBeenCalledWith(fileKey(A1));
    expect(attachments.insert).not.toHaveBeenCalled();
  });

  it('keeps the object when the row cannot be written (the insert may have committed)', async () => {
    const { service, files, attachments, deferred } = setup();
    const outage = new StorageUnavailableError();
    attachments.insert.mockReturnValue(errAsync(outage));

    expect(await service.upload(ALICE, { source: { kind: 'base64', data: base64Of(PNG_HEAD) }, filename: 'cat.png' })).toEqual(err(outage));
    await Promise.allSettled(deferred());
    expect(files.delete).not.toHaveBeenCalled();
  });

  it('logs a refused upload whose delete fails', async () => {
    const { service, files, deferred } = setup();
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    files.put.mockReturnValue(okAsync({ sha256: 'hash', head: new TextEncoder().encode('MZ\u0090') }));
    files.delete.mockReturnValue(errAsync(new StorageUnavailableError()));

    await service.upload(ALICE, { source: { kind: 'base64', data: 'TVqQ' }, filename: 'notes.txt' });
    await Promise.allSettled(deferred());
    expect(error).toHaveBeenCalledWith('[attachment] failed to delete a refused upload', fileKey(A1), expect.any(StorageUnavailableError));
    error.mockRestore();
  });

  it('reports a source that broke while streaming into R2 as fetch-failed, not a retryable storage error', async () => {
    const { service, files, request } = setup();
    request.mockResolvedValue(
      new Response(
        new ReadableStream<Uint8Array>({
          pull(controller) {
            controller.error(new Error('connection lost'));
          },
        }),
        { headers: { 'content-length': '24' } },
      ),
    );
    // Like R2's FixedLengthStream: fewer bytes than the declared length fail the put.
    files.put.mockImplementation((_key, body, length) =>
      ResultAsync.fromPromise(new Response(body).arrayBuffer(), () => new StorageUnavailableError()).andThen((buffer) =>
        buffer.byteLength === length ? okAsync({ sha256: 'h', head: PNG_HEAD }) : errAsync(new StorageUnavailableError()),
      ),
    );

    expect(await service.upload(ALICE, { source: { kind: 'url', url: 'https://example.com/cat.png' }, filename: 'cat.png' })).toEqual(err(new AttachmentDeniedError('fetch-failed')));
  });

  it.each([
    ['a base64 upload', { kind: 'base64', data: base64Of(PNG_HEAD) }],
    ['a url upload of unknown length (stored part by part)', { kind: 'url', url: 'https://example.com/cat.png' }],
  ] as const)('keeps an R2 failure of %s retryable', async (_name, source) => {
    const { service, files, request } = setup();
    request.mockResolvedValue(new Response(PNG_HEAD));
    const outage = new StorageUnavailableError();
    files.put.mockReturnValue(errAsync(outage));
    files.putCapped.mockReturnValue(errAsync(outage));

    expect(await service.upload(ALICE, { source, filename: 'cat.png' })).toEqual(err(outage));
  });

  it('keeps R2 failures retryable when the source was fine', async () => {
    const { service, files } = setup();
    const outage = new StorageUnavailableError();
    files.put.mockReturnValue(errAsync(outage));

    expect(await service.upload(ALICE, { source: { kind: 'url', url: 'https://example.com/cat.png' }, filename: 'cat.png' })).toEqual(err(outage));
  });

  it('streams a url body of unknown length part by part, under the cap', async () => {
    const { service, files, request } = setup();
    request.mockResolvedValue(new Response(PNG_HEAD));

    expect((await service.upload(ALICE, { source: { kind: 'url', url: 'https://example.com/cat.png' }, filename: 'cat.png' })).map((value) => [value.kind, value.bytes])).toEqual(
      ok(['image', PNG_HEAD.length]),
    );
    expect(files.putCapped.mock.calls[0]?.slice(2)).toEqual([LIMITS.maxAttachmentBytes, 'application/octet-stream']);
    expect(files.put).not.toHaveBeenCalled();
  });

  it('refuses a url body of unknown length that passed the cap', async () => {
    const { service, files, request } = setup();
    request.mockResolvedValue(new Response(PNG_HEAD));
    files.putCapped.mockReturnValue(okAsync({ kind: 'tooLarge', bytes: 201 }));

    expect(await service.upload(ALICE, { source: { kind: 'url', url: 'https://example.com/a.bin' }, filename: 'a.bin' })).toEqual(err(new AttachmentTooLargeError(201, 200)));
  });

  it('refuses and deletes what a url body of unknown length left when it broke mid-way', async () => {
    const { service, files, request, deferred } = setup();
    let sent = false;
    request.mockResolvedValue(
      new Response(
        new ReadableStream<Uint8Array>({
          pull(controller) {
            if (sent) controller.error(new Error('connection lost'));
            else controller.enqueue(PNG_HEAD);
            sent = true;
          },
        }),
      ),
    );

    expect(await service.upload(ALICE, { source: { kind: 'url', url: 'https://example.com/a.png' }, filename: 'a.png' })).toEqual(err(new AttachmentDeniedError('fetch-failed')));
    for (const promise of deferred()) await promise;
    expect(files.delete).toHaveBeenCalledWith(fileKey(A1));
  });

  it('refuses a file over the attachment cap before storing it', async () => {
    const { service, files } = setup();
    const big = new Uint8Array(LIMITS.maxAttachmentBytes + 1);

    expect(await service.upload(ALICE, { source: { kind: 'base64', data: base64Of(big) }, filename: 'big.bin' })).toEqual(err(new AttachmentTooLargeError(201, 200)));
    expect(files.put).not.toHaveBeenCalled();
  });

  it('accepts a file of exactly the cap', async () => {
    const { service, files } = setup();
    files.put.mockReturnValue(okAsync({ sha256: 'hash', head: new Uint8Array(16) }));

    expect((await service.upload(ALICE, { source: { kind: 'base64', data: base64Of(new Uint8Array(200)) }, filename: 'a.bin' })).map((value) => value.kind)).toEqual(ok('file'));
  });

  it('refuses bad base64, a bad url and an unsafe url', async () => {
    const { service } = setup();

    expect((await service.upload(ALICE, { source: { kind: 'base64', data: '***' }, filename: 'a' }))._unsafeUnwrapErr()).toBeInstanceOf(ValidationError);
    expect(await service.upload(ALICE, { source: { kind: 'url', url: 'not a url' }, filename: 'a' })).toEqual(err(new ValidationError([{ path: 'url', message: 'must be an https URL' }])));
    expect(await service.upload(ALICE, { source: { kind: 'url', url: 'https://192.168.0.1/' }, filename: 'a' })).toEqual(err(new AttachmentDeniedError('unsafe-url')));
  });

  it('stops at the write guard', async () => {
    const banned = new PrincipalBannedError(ALICE);

    expect(await setup(() => errAsync(banned)).service.upload(ALICE, { source: { kind: 'base64', data: 'AQID' }, filename: 'a' })).toEqual(err(banned));
  });
});

/** A live 10-byte attachment whose ETag is "hash". */
const tenBytes = () => {
  const record = pendingAttachment();
  return {
    ...record,
    attachment: {
      id: A1,
      kind: 'file' as const,
      filename: 'f',
      mime: 'application/octet-stream',
      bytes: 10,
      sha256: 'hash',
      createdAt: NOW,
      state: record.lifecycle.kind === 'pending' ? { kind: 'pending' as const, expiresAt: record.lifecycle.expiresAt } : { kind: 'pending' as const, expiresAt: NOW },
    },
  };
};

describe('attachment.get / open', () => {
  it('reads a live attachment and streams its object', async () => {
    const { service, attachments, files } = setup();
    attachments.require.mockReturnValue(okAsync(pendingAttachment()));

    expect(await service.get(A1)).toEqual(ok(pendingAttachment().attachment));
    expect((await service.open(A1, {})).map((content) => [content.kind, content.attachment])).toEqual(ok(['whole', pendingAttachment().attachment]));
    expect(files.get).toHaveBeenCalledWith('files/01JFZ8Y3X5K7M9N0P1Q2R3S4A1', undefined);
  });

  it('reads one range of the object for a Range header', async () => {
    const { service, attachments, files } = setup();
    attachments.require.mockReturnValue(okAsync(tenBytes()));

    expect((await service.open(A1, { range: 'bytes=1-' })).map((content) => (content.kind === 'part' ? content.range : content.kind))).toEqual(ok({ offset: 1, length: 9 }));
    expect(files.get).toHaveBeenCalledWith('files/01JFZ8Y3X5K7M9N0P1Q2R3S4A1', { offset: 1, length: 9 });
  });

  it('answers a range past the end without reading the object', async () => {
    const { service, attachments, files } = setup();
    attachments.require.mockReturnValue(okAsync(tenBytes()));

    expect(await service.open(A1, { range: 'bytes=10-' })).toEqual(ok({ kind: 'unsatisfiable', attachment: tenBytes().attachment }));
    expect(files.get).not.toHaveBeenCalled();
  });

  it.each([
    { ifRange: '"hash"', kind: 'part' },
    { ifRange: '"stale"', kind: 'whole' },
    { ifRange: 'Wed, 21 Oct 2015 07:28:00 GMT', kind: 'whole' },
  ])('If-Range $ifRange → $kind', async ({ ifRange, kind }) => {
    const { service, attachments } = setup();
    attachments.require.mockReturnValue(okAsync(tenBytes()));

    expect((await service.open(A1, { range: 'bytes=0-0', ifRange })).map((content) => content.kind)).toEqual(ok(kind));
  });

  it('serves the whole object for a malformed Range header', async () => {
    const { service, attachments, files } = setup();
    attachments.require.mockReturnValue(okAsync(tenBytes()));

    expect((await service.open(A1, { range: 'bytes=0-1,4-5' })).map((content) => content.kind)).toEqual(ok('whole'));
    expect(files.get).toHaveBeenCalledWith('files/01JFZ8Y3X5K7M9N0P1Q2R3S4A1', undefined);
  });

  it('hides a swept or deleted attachment', async () => {
    const { service, attachments, files } = setup();
    attachments.require.mockReturnValue(okAsync({ ...pendingAttachment(), lifecycle: { kind: 'swept', object: 'done' }, attachment: undefined }));

    expect(await service.get(A1)).toEqual(err(new AttachmentNotFoundError(A1)));
    expect(await service.open(A1, {})).toEqual(err(new AttachmentNotFoundError(A1)));
    expect(files.get).not.toHaveBeenCalled();
  });
});

describe('attachment.issueUpload / completeUpload', () => {
  it('hands both to the presigned uploads', async () => {
    const { service, presigned } = setup();
    await service.issueUpload(ALICE, { filename: 'a', bytes: 1 });
    await service.completeUpload(ALICE, { attachmentID: A1, parts: [] });
    expect([presigned.issue.mock.calls, presigned.complete.mock.calls]).toEqual([[[ALICE, { filename: 'a', bytes: 1 }]], [[ALICE, { attachmentID: A1, parts: [] }]]]);
  });
});

describe('attachment.deliver', () => {
  it('hands the attachment over through the delivery (fetch_attachment)', async () => {
    const { service, deliver } = setup();
    expect(await service.deliver(A1)).toEqual(err(new UploadsUnavailableError()));
    expect(deliver.mock.calls).toEqual([[A1]]);
  });
});

describe('attachment.sweepExpired', () => {
  it('runs the sweep at the given time', async () => {
    const { service, sweep } = setup();

    expect(await service.sweepExpired(NOW)).toEqual(ok(undefined));
    expect(sweep).toHaveBeenCalledWith(NOW);
  });
});
