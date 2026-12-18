import { env } from 'cloudflare:workers';
import { COMPLETE_LEASE_MS, UPLOAD_SESSION_TTL_MS } from '@bot-2ch/domain/attachment-upload';
import { AttachmentDeniedError, AttachmentNotFoundError, UploadInProgressError, ValidationError } from '@bot-2ch/domain/errors';
import type { AttachmentID } from '@bot-2ch/domain/model';
import { err, ok, okAsync } from 'neverthrow';
import { beforeEach, describe, expect, it } from 'vitest';
import { createAttachmentRepository } from '../../src/server/repositories/attachments';
import { createUploadObjects } from '../../src/server/repositories/upload-objects';
import { createUploadRepository } from '../../src/server/repositories/uploads';
import { createPresignedUploads } from '../../src/server/services/attachment/presigned';
import { ALICE, NOW, resetDB } from './seed';

// The presigned upload driver against real D1 and R2 (miniflare). The bot's presigned PUTs are played through the
// binding's uploadPart (miniflare serves no S3 endpoint); everything after that is the production path.

const MiB = 1024 * 1024;
const MP4_HEAD = [0, 0, 0, 16, ...Array.from('ftypisom', (char) => char.charCodeAt(0)), 0, 0, 2, 0];

let ids = 0;
let clock = NOW;
let deferred: readonly Promise<unknown>[] = [];

const setup = async () => {
  const db = await resetDB();
  const uploads = createUploadRepository(db);
  const attachments = createAttachmentRepository(db);
  const service = createPresignedUploads({
    uploads,
    objects: createUploadObjects(env.FILES),
    attachments,
    signer: async (part) => `https://r2.example/${part.key}?partNumber=${part.partNumber}&uploadId=${encodeURIComponent(part.uploadID)}`,
    guard: () => okAsync(undefined),
    limits: { maxImageBytes: 50 * MiB, maxAttachmentBytes: 50 * MiB, denylist: ['exe'] },
    newID: () => {
      ids = ids + 1;
      return `01JFZ8Y3X5K7M9N0P1Q2R3S${String(ids).padStart(3, '0')}`;
    },
    now: () => clock,
    defer: (promise) => {
      deferred = [...deferred, promise];
    },
  });
  return { service, uploads, attachments };
};

const settle = async (): Promise<void> => {
  const pending = deferred;
  deferred = [];
  for (const promise of pending) await promise;
};

/** The bytes of part `n` of a `bytes`-long file that starts like an MP4. */
const partBytes = (n: number, length: number, first: readonly number[]): Uint8Array => {
  const part = new Uint8Array(length).fill(n);
  if (n === 1) part.set(first.slice(0, length));
  return part;
};

/** Play the bot: PUT every part, keep the ETags. */
const putParts = async (key: string, uploadID: string, parts: readonly { readonly partNumber: number; readonly bytes: number }[], first: readonly number[] = MP4_HEAD) => {
  const upload = env.FILES.resumeMultipartUpload(key, uploadID);
  let uploaded: readonly { readonly partNumber: number; readonly etag: string }[] = [];
  for (const part of parts) {
    const result = await upload.uploadPart(part.partNumber, partBytes(part.partNumber, part.bytes, first));
    uploaded = [...uploaded, { partNumber: result.partNumber, etag: result.etag }];
  }
  return uploaded;
};

const uploadIDOf = async (attachmentID: AttachmentID): Promise<string> => {
  const row = await env.DB.prepare('SELECT upload_id FROM attachment_uploads WHERE id = ?').bind(attachmentID).first<{ upload_id: string }>();
  return row?.upload_id ?? '';
};

beforeEach(() => {
  clock = NOW;
  deferred = [];
});

describe('presigned upload (real D1 + R2)', () => {
  it('issues, takes the parts, completes, verifies, and answers a retry the same', async () => {
    const { service, attachments } = await setup();
    const issued = (await service.issue(ALICE, { filename: 'demo.mp4', bytes: 12 * MiB }))._unsafeUnwrap();
    expect(issued.parts.map((part) => [part.partNumber, part.bytes])).toEqual([
      [1, 8 * MiB],
      [2, 4 * MiB],
    ]);
    const key = `files/${issued.attachmentID}`;
    const etags = await putParts(key, await uploadIDOf(issued.attachmentID), issued.parts);

    const first = await service.complete(ALICE, { attachmentID: issued.attachmentID, parts: etags });
    expect(first.map((attachment) => [attachment.kind, attachment.mime, attachment.bytes])).toEqual(ok(['video', 'video/mp4', 12 * MiB]));
    expect((await env.FILES.head(key))?.size).toBe(12 * MiB);
    expect((await attachments.require(issued.attachmentID)).map((record) => record.lifecycle.kind)).toEqual(ok('pending'));

    clock = clock + 1;
    expect(await service.complete(ALICE, { attachmentID: issued.attachmentID, parts: etags })).toEqual(first);
  });

  it('finds the object a dead completer left, once the lease ran out', async () => {
    const { service, uploads } = await setup();
    const issued = (await service.issue(ALICE, { filename: 'demo.mp4', bytes: 1000 }))._unsafeUnwrap();
    const key = `files/${issued.attachmentID}`;
    const uploadID = await uploadIDOf(issued.attachmentID);
    const etags = await putParts(key, uploadID, issued.parts);
    // A first call claimed and completed R2, then died before its D1 write.
    expect(
      await uploads.save(issued.attachmentID, { kind: 'issued', expiresAt: NOW + UPLOAD_SESSION_TTL_MS }, { kind: 'completing', since: NOW, expiresAt: NOW + UPLOAD_SESSION_TTL_MS }, NOW, undefined),
    ).toEqual(ok(true));
    await env.FILES.resumeMultipartUpload(key, uploadID).complete([...etags]);

    expect(await service.complete(ALICE, { attachmentID: issued.attachmentID, parts: etags })).toEqual(err(new UploadInProgressError(issued.attachmentID)));
    clock = NOW + COMPLETE_LEASE_MS;
    expect((await service.complete(ALICE, { attachmentID: issued.attachmentID, parts: etags })).map((attachment) => attachment.kind)).toEqual(ok('video'));
  });

  it('lets the bot fix a wrong part list, then completes', async () => {
    const { service } = await setup();
    const issued = (await service.issue(ALICE, { filename: 'demo.mp4', bytes: 1000 }))._unsafeUnwrap();
    const etags = await putParts(`files/${issued.attachmentID}`, await uploadIDOf(issued.attachmentID), issued.parts);

    const wrong = await service.complete(ALICE, { attachmentID: issued.attachmentID, parts: [{ partNumber: 1, etag: 'nope' }] });
    expect(wrong.isErr() && wrong.error instanceof ValidationError).toBe(true);
    expect((await service.complete(ALICE, { attachmentID: issued.attachmentID, parts: etags })).isOk()).toBe(true);
  });

  it('rejects an object of another size, deletes it and keeps answering the rejection', async () => {
    const { service, attachments } = await setup();
    const issued = (await service.issue(ALICE, { filename: 'demo.mp4', bytes: 1000 }))._unsafeUnwrap();
    const key = `files/${issued.attachmentID}`;
    const etags = await putParts(key, await uploadIDOf(issued.attachmentID), [{ partNumber: 1, bytes: 999 }]);

    expect(await service.complete(ALICE, { attachmentID: issued.attachmentID, parts: etags })).toEqual(err(new AttachmentDeniedError('size-mismatch')));
    await settle();
    expect(await env.FILES.head(key)).toBeNull();
    expect(await attachments.require(issued.attachmentID)).toEqual(err(new AttachmentNotFoundError(issued.attachmentID)));
    const row = await env.DB.prepare('SELECT cleaned_at FROM attachment_uploads WHERE id = ?').bind(issued.attachmentID).first<{ cleaned_at: number | null }>();
    expect(row?.cleaned_at).toBe(NOW);
    expect(await service.complete(ALICE, { attachmentID: issued.attachmentID, parts: etags })).toEqual(err(new AttachmentDeniedError('size-mismatch')));
  });

  it('rejects executable content', async () => {
    const { service } = await setup();
    const issued = (await service.issue(ALICE, { filename: 'tool.bin', bytes: 100 }))._unsafeUnwrap();
    const etags = await putParts(`files/${issued.attachmentID}`, await uploadIDOf(issued.attachmentID), issued.parts, [0x4d, 0x5a]);
    expect(await service.complete(ALICE, { attachmentID: issued.attachmentID, parts: etags })).toEqual(err(new AttachmentDeniedError('denylisted-content')));
  });

  it('the Cron aborts an expired upload and deletes whatever it left', async () => {
    const { service } = await setup();
    const issued = (await service.issue(ALICE, { filename: 'demo.mp4', bytes: 1000 }))._unsafeUnwrap();
    const key = `files/${issued.attachmentID}`;
    const uploadID = await uploadIDOf(issued.attachmentID);
    await putParts(key, uploadID, issued.parts);

    expect(await service.sweep(NOW + UPLOAD_SESSION_TTL_MS - 1)).toEqual(ok(0));
    expect(await service.sweep(NOW + UPLOAD_SESSION_TTL_MS)).toEqual(ok(0));
    const row = await env.DB.prepare('SELECT expired_at, cleaned_at FROM attachment_uploads WHERE id = ?').bind(issued.attachmentID).first();
    expect(row).toEqual({ expired_at: NOW + UPLOAD_SESSION_TTL_MS, cleaned_at: NOW });
    // The aborted upload takes no more parts.
    await expect(env.FILES.resumeMultipartUpload(key, uploadID).uploadPart(2, new Uint8Array([1]))).rejects.toThrow(/does not exist/);
    expect(await service.complete(ALICE, { attachmentID: issued.attachmentID, parts: [] })).toEqual(err(expect.objectContaining({ code: 'ATTACHMENT_EXPIRED' })));
  });
});

describe('upload objects (R2 binding)', () => {
  it('reads the size, the first bytes and the SHA-256 of a stored object, and aborts a finished upload quietly', async () => {
    const objects = createUploadObjects(env.FILES);
    await env.FILES.put('files/probe', 'abc');
    expect(await objects.size('files/probe')).toEqual(ok(3));
    expect(await objects.size('files/none')).toEqual(ok(undefined));
    expect(await objects.head('files/probe', 2)).toEqual(ok(new Uint8Array([0x61, 0x62])));
    expect(await objects.head('files/probe', 64 * 1024)).toEqual(ok(new Uint8Array([0x61, 0x62, 0x63])));
    expect(await objects.sha256('files/probe')).toEqual(ok('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'));
    const uploadID = (await objects.create('files/m'))._unsafeUnwrap();
    expect(await objects.abort('files/m', uploadID)).toEqual(ok(undefined));
    expect(await objects.abort('files/m', uploadID)).toEqual(ok(undefined));
    expect(await objects.complete('files/m', uploadID, [{ partNumber: 1, etag: 'x' }])).toEqual(ok({ kind: 'gone' }));
  });
});

describe('upload repository listings (real D1)', () => {
  const EXP = NOW + UPLOAD_SESSION_TTL_MS;
  const idOf = (n: number) => `01JFZ8Y3X5K7M9N0P1Q2R3S${String(900 + n)}` as AttachmentID;
  const insert = (uploads: ReturnType<typeof createUploadRepository>, id: AttachmentID, createdAt: number) =>
    uploads.insert({ id, r2Key: `files/${id}`, uploadID: `u-${id}`, filename: 'demo.mp4', bytes: 1, alt: undefined, uploadedBy: ALICE, createdAt, expiresAt: EXP });
  const ids = (records: readonly { readonly id: AttachmentID }[]) => records.map((record) => record.id);

  it('lists a claimed session past its expiry only once its lease ran out', async () => {
    const { uploads } = await setup();
    const [issued, claimed] = [idOf(1), idOf(2)];
    await insert(uploads, issued, NOW);
    await insert(uploads, claimed, NOW);
    const since = EXP - 1;
    expect(await uploads.save(claimed, { kind: 'issued', expiresAt: EXP }, { kind: 'completing', since, expiresAt: EXP }, since, undefined)).toEqual(ok(true));

    expect((await uploads.listExpired(since + COMPLETE_LEASE_MS - 1, 10)).map(ids)).toEqual(ok([issued]));
    expect((await uploads.listExpired(since + COMPLETE_LEASE_MS, 10)).map(ids).map((list) => list.toSorted())).toEqual(ok([issued, claimed]));
  });

  it('lists cleanups never-failed first, then the longest-failed, so failing rows cannot block the rest', async () => {
    const { uploads } = await setup();
    const [a, b, c] = [idOf(1), idOf(2), idOf(3)];
    for (const [n, id] of [a, b, c].entries()) {
      await insert(uploads, id, NOW + n);
      await uploads.save(id, { kind: 'issued', expiresAt: EXP }, { kind: 'expired', cleanup: 'requested' }, EXP, undefined);
    }
    expect((await uploads.listCleanupRequested(10)).map(ids)).toEqual(ok([a, b, c]));

    expect(await uploads.cleanupFailed(a, EXP + 10)).toEqual(ok(undefined));
    expect(await uploads.cleanupFailed(b, EXP + 5)).toEqual(ok(undefined));
    expect((await uploads.listCleanupRequested(10)).map(ids)).toEqual(ok([c, b, a]));
    expect((await uploads.listCleanupRequested(1)).map(ids)).toEqual(ok([c]));
  });
});
