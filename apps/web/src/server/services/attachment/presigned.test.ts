import { COMPLETE_LEASE_MS, UPLOAD_SESSION_TTL_MS } from '@bot-2ch/domain/attachment-upload';
import type { UploadSession } from '@bot-2ch/domain/attachment-upload';
import {
  AttachmentDeniedError,
  AttachmentExpiredError,
  AttachmentNotFoundError,
  AttachmentTooLargeError,
  PrincipalBannedError,
  StorageUnavailableError,
  UploadInProgressError,
  UploadsUnavailableError,
  ValidationError,
} from '@bot-2ch/domain/errors';
import { ATTACHMENT_TTL_MS } from '@bot-2ch/domain/limits';
import { err, errAsync, ok, okAsync, ResultAsync } from 'neverthrow';
import { describe, expect, it, vi } from 'vitest';
import type { UploadObjects, UploadRecord, UploadRepository } from '../../repositories/ports';
import type { WriteGuard } from '../moderation/write-guard';
import { A1, ALICE, BOB, fakeAttachments, NOW } from '../write.fixture';
import { createPresignedUploads } from './presigned';
import type { PartToSign } from './presign';

const MiB = 1024 * 1024;
const KEY = `files/${A1}`;
const LIMITS = { maxImageBytes: 50 * MiB, maxAttachmentBytes: 50 * MiB, denylist: ['exe'] };
const MP4_HEAD = Uint8Array.from([0, 0, 0, 16, ...Array.from('ftypisom', (char) => char.charCodeAt(0)), 0, 0, 2, 0]);
const EXE_HEAD = Uint8Array.from([0x4d, 0x5a, 0x90, 0]);

const record = (session: UploadSession, fields: Partial<UploadRecord> = {}): UploadRecord => ({
  id: A1,
  r2Key: KEY,
  uploadID: 'u-1',
  filename: 'demo.mp4',
  bytes: 20 * MiB,
  alt: undefined,
  uploadedBy: ALICE,
  session,
  ...fields,
});

const issuedAt = (now: number): UploadSession => ({ kind: 'issued', expiresAt: now + UPLOAD_SESSION_TTL_MS });

const setup = (options: { readonly guard?: WriteGuard; readonly signer?: 'none'; readonly clock?: readonly number[] } = {}) => {
  let deferred: readonly Promise<unknown>[] = [];
  let ticks = options.clock ?? [];
  const uploads = {
    insert: vi.fn<UploadRepository['insert']>(() => okAsync(undefined)),
    require: vi.fn<UploadRepository['require']>((id) => errAsync(new AttachmentNotFoundError(id))),
    save: vi.fn<UploadRepository['save']>(() => okAsync(true)),
    listExpired: vi.fn<UploadRepository['listExpired']>(() => okAsync([])),
    listCleanupRequested: vi.fn<UploadRepository['listCleanupRequested']>(() => okAsync([])),
    cleanupFailed: vi.fn<UploadRepository['cleanupFailed']>(() => okAsync(undefined)),
  };
  const objects = {
    create: vi.fn<UploadObjects['create']>(() => okAsync('u-1')),
    complete: vi.fn<UploadObjects['complete']>(() => okAsync({ kind: 'completed' as const })),
    abort: vi.fn<UploadObjects['abort']>(() => okAsync(undefined)),
    size: vi.fn<UploadObjects['size']>(() => okAsync(20 * MiB)),
    head: vi.fn<UploadObjects['head']>(() => okAsync(MP4_HEAD)),
    sha256: vi.fn<UploadObjects['sha256']>(() => okAsync('digest')),
    delete: vi.fn<UploadObjects['delete']>(() => okAsync(undefined)),
  };
  const attachments = fakeAttachments();
  const sign = vi.fn<(part: PartToSign) => Promise<string>>(async (part) => `https://r2.example/${part.key}?partNumber=${part.partNumber}&len=${part.length}&exp=${part.expiresInSeconds}`);
  const uploadsService = createPresignedUploads({
    uploads,
    objects,
    attachments,
    signer: options.signer === 'none' ? undefined : sign,
    guard: options.guard ?? (() => okAsync(undefined)),
    limits: LIMITS,
    newID: () => A1,
    now: () => {
      const [next, ...rest] = ticks;
      ticks = rest;
      return next ?? NOW;
    },
    defer: (promise) => {
      deferred = [...deferred, promise];
    },
  });
  const settle = async (): Promise<void> => {
    for (const promise of deferred) await promise;
  };
  return { service: uploadsService, uploads, objects, attachments, sign, settle };
};

describe('issue (upload_attachment with size)', () => {
  it('creates the multipart upload, records the session, and signs one URL per part for its own key', async () => {
    const { service, uploads, objects, sign } = setup();

    const issued = await service.issue(ALICE, { filename: 'demo.mp4', bytes: 20 * MiB, alt: 'clip' });

    expect(issued).toEqual(
      ok({
        attachmentID: A1,
        partBytes: 8 * MiB,
        expiresAt: NOW + UPLOAD_SESSION_TTL_MS,
        parts: [
          { partNumber: 1, bytes: 8 * MiB, url: `https://r2.example/${KEY}?partNumber=1&len=${8 * MiB}&exp=900` },
          { partNumber: 2, bytes: 8 * MiB, url: `https://r2.example/${KEY}?partNumber=2&len=${8 * MiB}&exp=900` },
          { partNumber: 3, bytes: 4 * MiB, url: `https://r2.example/${KEY}?partNumber=3&len=${4 * MiB}&exp=900` },
        ],
      }),
    );
    expect(objects.create).toHaveBeenCalledWith(KEY);
    expect(uploads.insert).toHaveBeenCalledWith({
      id: A1,
      r2Key: KEY,
      uploadID: 'u-1',
      filename: 'demo.mp4',
      bytes: 20 * MiB,
      alt: 'clip',
      uploadedBy: ALICE,
      createdAt: NOW,
      expiresAt: NOW + UPLOAD_SESSION_TTL_MS,
    });
    expect(sign.mock.calls.map(([part]) => [part.key, part.uploadID])).toEqual([
      [KEY, 'u-1'],
      [KEY, 'u-1'],
      [KEY, 'u-1'],
    ]);
  });

  it('signs URLs that expire with the session, counted from now', async () => {
    const { service, sign } = setup({ clock: [NOW, NOW + 30_000] });
    await service.issue(ALICE, { filename: 'a.bin', bytes: 1 });
    expect(sign.mock.calls[0]?.[0].expiresInSeconds).toBe(870);
  });

  it('fails closed without R2 credentials, before spending the rate limit', async () => {
    const guard = vi.fn<WriteGuard>(() => okAsync(undefined));
    const { service, objects } = setup({ signer: 'none', guard });
    expect(await service.issue(ALICE, { filename: 'a.bin', bytes: 1 })).toEqual(err(new UploadsUnavailableError()));
    expect([guard.mock.calls.length, objects.create.mock.calls.length]).toEqual([0, 0]);
  });

  it('stops at the write guard (ban, rate limit)', async () => {
    const { service, objects } = setup({ guard: (principal) => errAsync(new PrincipalBannedError(principal)) });
    expect(await service.issue(ALICE, { filename: 'a.bin', bytes: 1 })).toEqual(err(new PrincipalBannedError(ALICE)));
    expect(objects.create).not.toHaveBeenCalled();
  });

  it('refuses a denylisted name and a size over the limit before creating anything', async () => {
    const { service, objects } = setup();
    expect(await service.issue(ALICE, { filename: 'setup.exe', bytes: 1 })).toEqual(err(new AttachmentDeniedError('denylisted-extension')));
    expect(await service.issue(ALICE, { filename: 'a.bin', bytes: 50 * MiB + 1 })).toEqual(err(new AttachmentTooLargeError(50 * MiB + 1, 50 * MiB)));
    expect(await service.issue(ALICE, { filename: 'a.bin', bytes: 50 * MiB })).toEqual(ok(expect.objectContaining({ attachmentID: A1 })));
    expect(objects.create).toHaveBeenCalledOnce();
  });

  it('aborts the multipart upload when the session row cannot be written', async () => {
    const { service, uploads, objects, settle } = setup();
    uploads.insert.mockReturnValue(errAsync(new StorageUnavailableError()));
    expect(await service.issue(ALICE, { filename: 'a.bin', bytes: 1 })).toEqual(err(new StorageUnavailableError()));
    await settle();
    expect(objects.abort).toHaveBeenCalledWith(KEY, 'u-1');
  });

  it('reports a signing failure as a storage error carrying its cause', async () => {
    const { service, sign } = setup();
    const cause = new Error('no crypto');
    sign.mockRejectedValueOnce(cause);
    expect((await service.issue(ALICE, { filename: 'a.bin', bytes: 1 })).mapErr((error) => [error.constructor, error.cause])).toEqual(err([StorageUnavailableError, cause]));
  });
});

const PARTS = [
  { partNumber: 1, etag: 'e1' },
  { partNumber: 2, etag: 'e2' },
  { partNumber: 3, etag: 'e3' },
];

const video = {
  id: A1,
  kind: 'video',
  filename: 'demo.mp4',
  mime: 'video/mp4',
  bytes: 20 * MiB,
  sha256: 'digest',
  createdAt: NOW,
  state: { kind: 'pending', expiresAt: NOW + ATTACHMENT_TTL_MS },
  width: null,
  height: null,
} as const;

const claimed = (since: number = NOW): UploadSession => ({ kind: 'completing', since, expiresAt: NOW + UPLOAD_SESSION_TTL_MS });

describe('complete (complete_attachment_upload)', () => {
  it('claims, completes the multipart upload, checks the object and records it as verified with its attachments row', async () => {
    const { service, uploads, objects } = setup();
    uploads.require.mockReturnValue(okAsync(record(issuedAt(NOW))));

    expect(await service.complete(ALICE, { attachmentID: A1, parts: PARTS })).toEqual(ok(video));
    expect(uploads.save.mock.calls).toEqual([
      [A1, issuedAt(NOW), claimed(), NOW, undefined],
      [A1, claimed(), { kind: 'verified' }, NOW, { attachment: video, r2Key: KEY, uploadedBy: ALICE }],
    ]);
    expect(objects.complete).toHaveBeenCalledWith(KEY, 'u-1', PARTS);
    expect(objects.head).toHaveBeenCalledWith(KEY, 64 * 1024);
  });

  it('hides another principal’s upload', async () => {
    const { service, uploads } = setup();
    uploads.require.mockReturnValue(okAsync(record(issuedAt(NOW))));
    expect(await service.complete(BOB, { attachmentID: A1, parts: PARTS })).toEqual(err(new AttachmentNotFoundError(A1)));
    expect(uploads.save).not.toHaveBeenCalled();
  });

  it('answers a retry of a verified upload with the same attachment, without touching R2', async () => {
    const { service, uploads, objects, attachments } = setup();
    uploads.require.mockReturnValue(okAsync(record({ kind: 'verified' })));
    attachments.require.mockReturnValue(okAsync({ id: A1, r2Key: KEY, lifecycle: { kind: 'pending', expiresAt: NOW, uploadedBy: ALICE }, attachment: video }));

    expect(await service.complete(ALICE, { attachmentID: A1, parts: PARTS })).toEqual(ok(video));
    expect([uploads.save.mock.calls.length, objects.complete.mock.calls.length]).toEqual([0, 0]);
  });

  it('answers a retry of a verified upload whose row is gone (swept, deleted) as not found', async () => {
    const { service, uploads, attachments } = setup();
    uploads.require.mockReturnValue(okAsync(record({ kind: 'verified' })));
    attachments.require.mockReturnValue(okAsync({ id: A1, r2Key: KEY, lifecycle: { kind: 'swept', object: 'done' }, attachment: undefined }));
    expect(await service.complete(ALICE, { attachmentID: A1, parts: PARTS })).toEqual(err(new AttachmentNotFoundError(A1)));
  });

  it.each<{ name: string; session: UploadSession; expected: unknown }>([
    { name: 'rejected', session: { kind: 'rejected', rejection: { kind: 'denied', reason: 'size-mismatch' }, cleanup: 'done' }, expected: new AttachmentDeniedError('size-mismatch') },
    { name: 'expired', session: { kind: 'expired', cleanup: 'requested' }, expected: new AttachmentExpiredError(A1) },
    { name: 'completing within the lease', session: claimed(NOW - COMPLETE_LEASE_MS + 1), expected: new UploadInProgressError(A1) },
    { name: 'completing past its expiry, within the lease', session: { kind: 'completing', since: NOW - 1, expiresAt: NOW }, expected: new UploadInProgressError(A1) },
  ])('answers a $name session from the row', async ({ session, expected }) => {
    const { service, uploads, objects } = setup();
    uploads.require.mockReturnValue(okAsync(record(session)));
    expect(await service.complete(ALICE, { attachmentID: A1, parts: PARTS })).toEqual(err(expected));
    expect(objects.complete).not.toHaveBeenCalled();
    expect(uploads.save).not.toHaveBeenCalled();
  });

  const expiredRequested: UploadSession = { kind: 'expired', cleanup: 'requested' };

  it.each<{ name: string; session: UploadSession }>([
    { name: 'an issued session', session: { kind: 'issued', expiresAt: NOW } },
    { name: 'a dead completer’s session (lease out)', session: { kind: 'completing', since: NOW - COMPLETE_LEASE_MS, expiresAt: NOW } },
  ])('expires $name past its expiry at once, answers expired and cleans up', async ({ session }) => {
    const { service, uploads, objects, settle } = setup();
    uploads.require.mockReturnValueOnce(okAsync(record(session))).mockReturnValueOnce(okAsync(record(expiredRequested)));
    expect(await service.complete(ALICE, { attachmentID: A1, parts: PARTS })).toEqual(err(new AttachmentExpiredError(A1)));
    await settle();
    expect(uploads.save.mock.calls.map(([, from, to, now]) => [from, to, now])).toEqual([
      [session, expiredRequested, NOW],
      [expiredRequested, { kind: 'expired', cleanup: 'done' }, NOW],
    ]);
    expect([objects.abort.mock.calls, objects.delete.mock.calls, objects.complete.mock.calls.length]).toEqual([[[KEY, 'u-1']], [[KEY]], 0]);
  });

  it('answers from the row, and cleans nothing, when the inline expiry lost the race', async () => {
    const { service, uploads, objects, settle } = setup();
    uploads.require.mockReturnValueOnce(okAsync(record({ kind: 'issued', expiresAt: NOW }))).mockReturnValueOnce(okAsync(record({ kind: 'expired', cleanup: 'done' })));
    uploads.save.mockReturnValueOnce(okAsync(false));
    expect(await service.complete(ALICE, { attachmentID: A1, parts: PARTS })).toEqual(err(new AttachmentExpiredError(A1)));
    await settle();
    expect([uploads.save.mock.calls.length, objects.abort.mock.calls.length, objects.delete.mock.calls.length]).toEqual([1, 0, 0]);
  });

  it('claims a session whose completer died once the lease ran out, and finds the object already completed', async () => {
    const { service, uploads, objects } = setup();
    uploads.require.mockReturnValue(okAsync(record(claimed(NOW - COMPLETE_LEASE_MS))));
    objects.complete.mockReturnValue(okAsync({ kind: 'gone' }));

    expect(await service.complete(ALICE, { attachmentID: A1, parts: PARTS })).toEqual(ok(video));
    expect(uploads.save.mock.calls[0]?.slice(1, 3)).toEqual([claimed(NOW - COMPLETE_LEASE_MS), claimed(NOW)]);
  });

  it('re-reads the row when another call took the claim first', async () => {
    const { service, uploads, objects } = setup();
    uploads.require.mockReturnValueOnce(okAsync(record(issuedAt(NOW)))).mockReturnValueOnce(okAsync(record(claimed())));
    uploads.save.mockReturnValueOnce(okAsync(false));
    expect(await service.complete(ALICE, { attachmentID: A1, parts: PARTS })).toEqual(err(new UploadInProgressError(A1)));
    expect(objects.complete).not.toHaveBeenCalled();
  });

  it('releases the claim when the parts are wrong, so the bot can fix them', async () => {
    const { service, uploads, objects } = setup();
    uploads.require.mockReturnValue(okAsync(record(issuedAt(NOW))));
    objects.complete.mockReturnValue(okAsync({ kind: 'invalidParts', message: 'One or more of the specified parts could not be found. (10025)' }));
    expect(await service.complete(ALICE, { attachmentID: A1, parts: PARTS })).toEqual(
      err(new ValidationError([{ path: 'parts', message: 'One or more of the specified parts could not be found. (10025)' }])),
    );
    expect(uploads.save.mock.calls[1]?.slice(1, 3)).toEqual([claimed(), issuedAt(NOW)]);
  });

  it('refuses a part list that misses a part before R2 sees it, and releases the claim', async () => {
    const { service, uploads, objects } = setup();
    uploads.require.mockReturnValue(okAsync(record(issuedAt(NOW))));

    expect(await service.complete(ALICE, { attachmentID: A1, parts: PARTS.slice(0, 2) })).toEqual(err(new ValidationError([{ path: 'parts', message: 'give every part from 1 to 3 exactly once' }])));
    expect(objects.complete).not.toHaveBeenCalled();
    expect(uploads.save.mock.calls[1]?.slice(1, 3)).toEqual([claimed(), issuedAt(NOW)]);
  });

  it('hands R2 the parts in order', async () => {
    const { service, uploads, objects } = setup();
    uploads.require.mockReturnValue(okAsync(record(issuedAt(NOW))));

    await service.complete(ALICE, { attachmentID: A1, parts: PARTS.toReversed() });
    expect(objects.complete).toHaveBeenCalledWith(KEY, 'u-1', PARTS);
  });

  it('releases the claim on an R2 failure (retryable)', async () => {
    const { service, uploads, objects } = setup();
    uploads.require.mockReturnValue(okAsync(record(issuedAt(NOW))));
    objects.complete.mockReturnValue(errAsync(new StorageUnavailableError()));
    expect(await service.complete(ALICE, { attachmentID: A1, parts: PARTS })).toEqual(err(new StorageUnavailableError()));
    expect(uploads.save.mock.calls[1]?.slice(1, 3)).toEqual([claimed(), issuedAt(NOW)]);
  });

  it('gives up without calling R2 once its lease ran out', async () => {
    const { service, uploads, objects } = setup({ clock: [NOW, NOW + COMPLETE_LEASE_MS] });
    uploads.require.mockReturnValue(okAsync(record(issuedAt(NOW))));
    expect((await service.complete(ALICE, { attachmentID: A1, parts: PARTS })).mapErr((error) => [error.constructor, (error.cause as Error | undefined)?.message])).toEqual(
      err([StorageUnavailableError, 'complete ran past its lease']),
    );
    expect(objects.complete).not.toHaveBeenCalled();
  });

  it.each<{ name: string; size: number | undefined; head?: Uint8Array; filename?: string; rejection: unknown }>([
    { name: 'no object at all', size: undefined, rejection: new AttachmentDeniedError('upload-incomplete') },
    { name: 'a size other than declared', size: 20 * MiB - 1, rejection: new AttachmentDeniedError('size-mismatch') },
    { name: 'executable content', size: 20 * MiB, head: EXE_HEAD, rejection: new AttachmentDeniedError('denylisted-content') },
  ])('rejects $name, deletes the object and aborts the upload', async ({ size, head, rejection }) => {
    const { service, uploads, objects, settle } = setup();
    uploads.require.mockReturnValue(okAsync(record(issuedAt(NOW))));
    objects.size.mockReturnValue(okAsync(size));
    if (head !== undefined) objects.head.mockReturnValue(okAsync(head));

    expect(await service.complete(ALICE, { attachmentID: A1, parts: PARTS })).toEqual(err(rejection));
    await settle();
    expect(objects.abort).toHaveBeenCalledWith(KEY, 'u-1');
    expect(objects.delete).toHaveBeenCalledWith(KEY);
    expect(objects.abort.mock.invocationCallOrder[0]).toBeLessThan(objects.delete.mock.invocationCallOrder[0] ?? 0);
    const saved = uploads.save.mock.calls.map(([, from, to]) => [from.kind, to.kind]);
    expect(saved).toEqual([
      ['issued', 'completing'],
      ['completing', 'rejected'],
      ['rejected', 'rejected'],
    ]);
    expect(objects.sha256).not.toHaveBeenCalled();
  });

  it('rejects a too-large object (the limit dropped after issue)', async () => {
    const s = setup();
    s.uploads.require.mockReturnValue(okAsync(record(issuedAt(NOW), { bytes: 60 * MiB })));
    s.objects.size.mockReturnValue(okAsync(60 * MiB));
    const eight = Array.from({ length: 8 }, (_, index) => ({ partNumber: index + 1, etag: `e${index + 1}` }));
    expect(await s.service.complete(ALICE, { attachmentID: A1, parts: eight })).toEqual(err(new AttachmentTooLargeError(60 * MiB, 50 * MiB)));
  });

  it('answers from the row when the verdict lost the race', async () => {
    const { service, uploads, attachments } = setup();
    const theirs = { ...video, sha256: 'stored by the winner' };
    uploads.require.mockReturnValueOnce(okAsync(record(issuedAt(NOW)))).mockReturnValueOnce(okAsync(record({ kind: 'verified' })));
    uploads.save.mockReturnValueOnce(okAsync(true)).mockReturnValueOnce(okAsync(false));
    attachments.require.mockReturnValue(okAsync({ id: A1, r2Key: KEY, lifecycle: { kind: 'pending', expiresAt: NOW, uploadedBy: ALICE }, attachment: theirs }));
    expect(await service.complete(ALICE, { attachmentID: A1, parts: PARTS })).toEqual(ok(theirs));
  });

  it('answers from the row, and cleans nothing, when a rejection lost the race', async () => {
    const { service, uploads, objects, attachments, settle } = setup();
    uploads.require.mockReturnValueOnce(okAsync(record(issuedAt(NOW)))).mockReturnValueOnce(okAsync(record({ kind: 'verified' })));
    uploads.save.mockReturnValueOnce(okAsync(true)).mockReturnValueOnce(okAsync(false));
    objects.size.mockReturnValue(okAsync(undefined));
    attachments.require.mockReturnValue(okAsync({ id: A1, r2Key: KEY, lifecycle: { kind: 'pending', expiresAt: NOW, uploadedBy: ALICE }, attachment: video }));
    expect(await service.complete(ALICE, { attachmentID: A1, parts: PARTS })).toEqual(ok(video));
    await settle();
    expect([objects.abort.mock.calls.length, objects.delete.mock.calls.length]).toEqual([0, 0]);
  });

  it.each<{ name: string; abort: boolean; remove: boolean }>([
    { name: 'the abort fails (the delete still runs)', abort: false, remove: true },
    { name: 'the delete fails', abort: true, remove: false },
    { name: 'both fail', abort: false, remove: false },
  ])('keeps the rejection marked requested and notes the failure when $name (the Cron retries)', async ({ abort, remove }) => {
    const { service, uploads, objects, settle } = setup();
    uploads.require.mockReturnValue(okAsync(record(issuedAt(NOW))));
    objects.size.mockReturnValue(okAsync(undefined));
    objects.abort.mockReturnValue(abort ? okAsync(undefined) : errAsync(new StorageUnavailableError()));
    objects.delete.mockReturnValue(remove ? okAsync(undefined) : errAsync(new StorageUnavailableError()));
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    await service.complete(ALICE, { attachmentID: A1, parts: PARTS });
    await settle();
    expect([objects.abort.mock.calls, objects.delete.mock.calls]).toEqual([[[KEY, 'u-1']], [[KEY]]]);
    expect(objects.abort.mock.invocationCallOrder[0]).toBeLessThan(objects.delete.mock.invocationCallOrder[0] ?? 0);
    expect(uploads.save).toHaveBeenCalledTimes(2);
    expect(uploads.cleanupFailed.mock.calls).toEqual([[A1, NOW]]);
    expect(log).toHaveBeenCalledWith('[upload] cleanup failed', A1, expect.any(StorageUnavailableError));
    log.mockRestore();
  });

  it('notes a failed abort only after the delete has finished', async () => {
    const { service, uploads, objects, settle } = setup();
    uploads.require.mockReturnValue(okAsync(record(issuedAt(NOW))));
    objects.size.mockReturnValue(okAsync(undefined));
    objects.abort.mockReturnValue(errAsync(new StorageUnavailableError()));
    let deleted = false;
    objects.delete.mockReturnValue(
      new ResultAsync(
        (async () => {
          await new Promise((resolve) => setTimeout(resolve, 5));
          deleted = true;
          return ok(undefined);
        })(),
      ),
    );
    let deletedWhenNoted: boolean | undefined;
    uploads.cleanupFailed.mockImplementation(() => {
      deletedWhenNoted = deleted;
      return okAsync(undefined);
    });
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    await service.complete(ALICE, { attachmentID: A1, parts: PARTS });
    await settle();
    expect(deletedWhenNoted).toBe(true);
    log.mockRestore();
  });

  it('logs the cleanup failure even when noting it fails', async () => {
    const { service, uploads, objects, settle } = setup();
    uploads.require.mockReturnValue(okAsync(record(issuedAt(NOW))));
    objects.size.mockReturnValue(okAsync(undefined));
    objects.delete.mockReturnValue(errAsync(new StorageUnavailableError({ cause: new Error('delete') })));
    uploads.cleanupFailed.mockReturnValue(errAsync(new StorageUnavailableError({ cause: new Error('note') })));
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    await service.complete(ALICE, { attachmentID: A1, parts: PARTS });
    await settle();
    expect(log).toHaveBeenCalledWith('[upload] cleanup failed', A1, new StorageUnavailableError({ cause: new Error('delete') }));
    log.mockRestore();
  });
});

describe('sweep (Cron)', () => {
  it('expires sessions past their expiry and cleans them up, then retries cleanups still requested', async () => {
    const { service, uploads, objects } = setup();
    const expiring = record(issuedAt(NOW - UPLOAD_SESSION_TTL_MS));
    const leftover = record({ kind: 'rejected', rejection: { kind: 'denied', reason: 'size-mismatch' }, cleanup: 'requested' }, { r2Key: 'files/other', uploadID: 'u-2' });
    uploads.listExpired.mockReturnValue(okAsync([expiring]));
    uploads.listCleanupRequested.mockReturnValue(okAsync([leftover]));

    expect(await service.sweep(NOW)).toEqual(ok(0));
    expect(uploads.save.mock.calls.map(([, from, to]) => [from.kind, to])).toEqual([
      ['issued', { kind: 'expired', cleanup: 'requested' }],
      ['expired', { kind: 'expired', cleanup: 'done' }],
      ['rejected', { kind: 'rejected', rejection: { kind: 'denied', reason: 'size-mismatch' }, cleanup: 'done' }],
    ]);
    expect(objects.abort.mock.calls).toEqual([
      [KEY, 'u-1'],
      ['files/other', 'u-2'],
    ]);
    expect(objects.delete.mock.calls).toEqual([[KEY], ['files/other']]);
  });

  it('leaves a session another writer moved, and counts failures of both lists without stopping', async () => {
    const { service, uploads, objects } = setup();
    const other = 'other' as typeof A1;
    uploads.listExpired.mockReturnValue(okAsync([record(issuedAt(NOW - UPLOAD_SESSION_TTL_MS)), record(issuedAt(NOW - UPLOAD_SESSION_TTL_MS), { id: other })]));
    uploads.listCleanupRequested.mockReturnValue(okAsync([record({ kind: 'expired', cleanup: 'requested' }, { id: other })]));
    uploads.save.mockReturnValueOnce(okAsync(false)).mockReturnValueOnce(errAsync(new StorageUnavailableError()));
    objects.abort.mockReturnValue(errAsync(new StorageUnavailableError()));
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    expect(await service.sweep(NOW)).toEqual(ok(2));
    expect(log.mock.calls.map(([message, id]) => [message, id])).toEqual([
      ['[sweeper] expired upload failed', other],
      ['[sweeper] upload cleanup failed', other],
    ]);
    log.mockRestore();
  });

  it('notes a failed cleanup so the next run tries the others first', async () => {
    const { service, uploads, objects } = setup();
    uploads.listCleanupRequested.mockReturnValue(okAsync([record({ kind: 'expired', cleanup: 'requested' })]));
    objects.delete.mockReturnValue(errAsync(new StorageUnavailableError()));
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    expect(await service.sweep(NOW)).toEqual(ok(1));
    expect(uploads.cleanupFailed.mock.calls).toEqual([[A1, NOW]]);
    expect(uploads.save).not.toHaveBeenCalled();
    log.mockRestore();
  });

  it('does not expire a session that is still live', async () => {
    const { service, uploads } = setup();
    uploads.listExpired.mockReturnValue(okAsync([record(issuedAt(NOW))]));
    expect(await service.sweep(NOW)).toEqual(ok(0));
    expect(uploads.save).not.toHaveBeenCalled();
  });

  it('fails as a whole when a listing fails', async () => {
    const { service, uploads } = setup();
    uploads.listExpired.mockReturnValue(errAsync(new StorageUnavailableError()));
    expect(await service.sweep(NOW)).toEqual(err(new StorageUnavailableError()));
  });
});
