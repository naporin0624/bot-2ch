import { StorageUnavailableError } from '@bot-2ch/domain/errors';
import { errAsync, okAsync } from 'neverthrow';
import type { DB } from './d1';
import { fromStorage } from './d1';
import { PART_BYTES } from '@bot-2ch/domain/part-plan';
import type { CappedPut, ClaimResult, FileListing, FileStore, StoredObject } from './ports';
import { createSweepMark } from './sweep-marks';
import { ownedKeys, parentOf } from '@bot-2ch/domain/frame-sheet';

/** Bytes kept from the start of an upload: enough for magic bytes and for image sizes (JPEG SOF can sit late). */
export const HEAD_BYTES = 64 * 1024;

/** The DOM lib's Crypto type wins in this tsconfig; workerd's crypto also has DigestStream. */
type WorkersCrypto = { readonly DigestStream: typeof DigestStream };

const toHex = (bytes: ArrayBuffer): string => Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, '0')).join('');

/** Passes bytes through and keeps a copy of the first `limit`. */
const captureHead = (limit: number) => {
  let head = new Uint8Array(0);
  const stream = new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      if (head.length < limit) {
        const next = new Uint8Array(Math.min(limit, head.length + chunk.length));
        next.set(head);
        next.set(chunk.subarray(0, next.length - head.length), head.length);
        head = next;
      }
      controller.enqueue(chunk);
    },
  });
  return { stream, head: () => head };
};

const settled = async (promise: Promise<unknown>): Promise<void> => {
  try {
    await promise;
  } catch {
    // Observed here; the put already reported the failure.
  }
};

/**
 * R2 needs a known length, so the bytes go through a FixedLengthStream (it errors when the source holds more or
 * fewer). The same pass hashes them (DigestStream) and keeps the head for kind detection.
 */
const streamInto = async (bucket: R2Bucket, key: string, body: ReadableStream<Uint8Array>, length: number, mime: string): Promise<StoredObject> => {
  const fixed = new FixedLengthStream(length);
  const digest = new (crypto as unknown as WorkersCrypto).DigestStream('SHA-256');
  const capture = captureHead(HEAD_BYTES);
  const [toBucket, toDigest] = body.pipeThrough(capture.stream).tee();
  const piping = toBucket.pipeTo(fixed.writable);
  const hashing = toDigest.pipeTo(digest);
  try {
    await bucket.put(key, fixed.readable, { httpMetadata: { contentType: mime } });
  } finally {
    // Settle both pipes so neither rejects unobserved; the put already failed if they did.
    await settled(piping);
    await settled(hashing);
    await settled(digest.digest);
  }
  return { sha256: toHex(await digest.digest), head: capture.head() };
};

const concat = (chunks: readonly Uint8Array[]): Uint8Array => {
  const joined = new Uint8Array(chunks.reduce((total, chunk) => total + chunk.length, 0));
  let offset = 0;
  for (const chunk of chunks) {
    joined.set(chunk, offset);
    offset = offset + chunk.length;
  }
  return joined;
};

/** Bytes waiting to become a part, and what has gone through so far. */
type Spool = { readonly pending: readonly Uint8Array[]; readonly pendingBytes: number; readonly parts: readonly R2UploadedPart[]; readonly bytes: number; readonly head: Uint8Array };

const keepHead = (head: Uint8Array, chunk: Uint8Array): Uint8Array => (head.length >= HEAD_BYTES ? head : concat([head, chunk.subarray(0, HEAD_BYTES - head.length)]));

/** Uploads every full part the spool holds (all but the last part are exactly PART_BYTES, as R2 requires). */
const flushParts = async (upload: R2MultipartUpload, spool: Spool): Promise<Spool> => {
  let current = spool;
  while (current.pendingBytes >= PART_BYTES) {
    const joined = concat(current.pending);
    const part = await upload.uploadPart(current.parts.length + 1, joined.subarray(0, PART_BYTES));
    const rest = joined.subarray(PART_BYTES);
    current = { ...current, pending: [rest], pendingBytes: rest.length, parts: [...current.parts, part] };
  }
  return current;
};

const spoolInto = async (upload: R2MultipartUpload, reader: ReadableStreamDefaultReader<Uint8Array>, digest: WritableStreamDefaultWriter<Uint8Array>, maxBytes: number): Promise<Spool> => {
  let spool: Spool = { pending: [], pendingBytes: 0, parts: [], bytes: 0, head: new Uint8Array(0) };
  for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) {
    spool = {
      ...spool,
      pending: [...spool.pending, chunk.value],
      pendingBytes: spool.pendingBytes + chunk.value.length,
      bytes: spool.bytes + chunk.value.length,
      head: keepHead(spool.head, chunk.value),
    };
    if (spool.bytes > maxBytes) {
      await reader.cancel();
      return spool;
    }
    await digest.write(chunk.value);
    spool = await flushParts(upload, spool);
  }
  return spool;
};

const putCapped = async (bucket: R2Bucket, key: string, body: ReadableStream<Uint8Array>, maxBytes: number, mime: string): Promise<CappedPut> => {
  const upload = await bucket.createMultipartUpload(key, { httpMetadata: { contentType: mime } });
  const digest = new (crypto as unknown as WorkersCrypto).DigestStream('SHA-256');
  const writer = digest.getWriter();
  try {
    const spool = await spoolInto(upload, body.getReader(), writer, maxBytes);
    if (spool.bytes > maxBytes) {
      await upload.abort();
      return { kind: 'tooLarge', bytes: spool.bytes };
    }
    const last = spool.pendingBytes > 0 || spool.parts.length === 0 ? [await upload.uploadPart(spool.parts.length + 1, concat(spool.pending))] : [];
    await upload.complete([...spool.parts, ...last]);
    await writer.close();
    return { kind: 'stored', stored: { sha256: toHex(await digest.digest), head: spool.head }, bytes: spool.bytes };
  } catch (error) {
    await settled(upload.abort());
    throw error;
  }
};

const attemptOf = (object: R2Object): number => {
  const attempt = Number(object.customMetadata?.['attempt']);
  return Number.isInteger(attempt) && attempt > 0 ? attempt : 1;
};

const won = (attempt: number): ClaimResult => ({ kind: 'won', attempt });
const HELD: ClaimResult = { kind: 'held' };

/** A put only when the key is absent; otherwise a put over a holder older than the TTL (matching its etag) as its next attempt. */
const claimMarker = async (bucket: R2Bucket, key: string, now: number, staleAfterMs: number): Promise<ClaimResult> => {
  const put = (attempt: number, onlyIf: R2Conditional) => bucket.put(key, String(now), { onlyIf, customMetadata: { attempt: String(attempt) } });
  if ((await put(1, { etagDoesNotMatch: '*' })) !== null) return won(1);
  const held = await bucket.head(key);
  if (held === null || now - held.uploaded.getTime() < staleAfterMs) return HELD;
  const next = attemptOf(held) + 1;
  return (await put(next, { etagMatches: held.etag })) === null ? HELD : won(next);
};

const MARK_BODY = 'no frames';

export const createFileStore = (bucket: R2Bucket): FileStore => ({
  put: (key, body, length, mime) => fromStorage(streamInto(bucket, key, body, length, mime)),
  putCapped: (key, body, maxBytes, mime) => fromStorage(putCapped(bucket, key, body, maxBytes, mime)),
  get: (key, range) =>
    fromStorage(bucket.get(key, range === undefined ? {} : { range })).andThen((object) =>
      object === null ? errAsync(new StorageUnavailableError({ cause: new Error(`file object ${key} is missing`) })) : okAsync(object.body),
    ),
  find: (key) => fromStorage(bucket.get(key)).map((object) => (object === null ? undefined : object.body)),
  head: (key) => fromStorage(bucket.head(key)).map((object) => (object === null ? undefined : { uploadedAt: object.uploaded.getTime(), metadata: object.customMetadata ?? {} })),
  mark: (key, metadata) => fromStorage(bucket.put(key, MARK_BODY, { customMetadata: { ...metadata } })).map(() => undefined),
  claim: (key, now, staleAfterMs) => fromStorage(claimMarker(bucket, key, now, staleAfterMs)),
  delete: (key) => fromStorage(bucket.delete(key)),
});

const PREFIX = 'files/';
/** The sweep_marks row of the Cron's walk over files/. */
const FILE_MARK = 'files';

/** files/ in FILES for the Cron, with the attachments rows that hold each key (looked up by the id in the key). */
export const createFileListing = (bucket: R2Bucket, db: DB): FileListing => {
  const mark = createSweepMark(db, FILE_MARK);
  return {
    list: (startAfter, limit) =>
      fromStorage(bucket.list({ prefix: PREFIX, limit, ...(startAfter === undefined ? {} : { startAfter }) })).map((listed) => ({
        objects: listed.objects.map((object) => ({ key: object.key, uploadedAt: object.uploaded.getTime() })),
        more: listed.truncated,
      })),
    owned: (keys) => {
      if (keys.length === 0) return okAsync(new Set<string>());
      // frames/ keys (sheet, failure marker) are owned through their attachment's row (domain frame-sheet.ts).
      const parents = [...new Set(keys.map((key) => parentOf(key).parent))];
      const ids = parents.map((key) => key.slice(PREFIX.length));
      return fromStorage(
        db.$client
          .prepare('SELECT r2_key, object_deleted_at FROM attachments WHERE id IN (SELECT value FROM json_each(?1)) AND r2_key IN (SELECT value FROM json_each(?2))')
          .bind(JSON.stringify(ids), JSON.stringify(parents))
          .all<{ r2_key: string; object_deleted_at: number | null }>(),
      ).map(({ results }) =>
        ownedKeys(
          keys,
          results.map((row) => ({ r2Key: row.r2_key, objectDeletedAt: row.object_deleted_at ?? undefined })),
        ),
      );
    },
    readMark: () => mark.read(),
    writeMark: (lastKey) => mark.write(lastKey),
  };
};
