import { StorageUnavailableError } from '@bot-2ch/domain/errors';
import { errAsync, okAsync } from 'neverthrow';
import type { DB } from './d1';
import { fromStorage } from './d1';
import type { FileListing, FileStore, StoredObject } from './ports';
import { createSweepMark } from './sweep-marks';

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

export const createFileStore = (bucket: R2Bucket): FileStore => ({
  put: (key, body, length, mime) => fromStorage(streamInto(bucket, key, body, length, mime)),
  get: (key, range) =>
    fromStorage(bucket.get(key, range === undefined ? {} : { range })).andThen((object) =>
      object === null ? errAsync(new StorageUnavailableError({ cause: new Error(`file object ${key} is missing`) })) : okAsync(object.body),
    ),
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
      const ids = keys.map((key) => key.slice(PREFIX.length));
      return fromStorage(
        db.$client
          .prepare('SELECT r2_key FROM attachments WHERE id IN (SELECT value FROM json_each(?1)) AND r2_key IN (SELECT value FROM json_each(?2))')
          .bind(JSON.stringify(ids), JSON.stringify(keys))
          .all<{ r2_key: string }>(),
      ).map(({ results }) => new Set(results.map((row) => row.r2_key)));
    },
    readMark: () => mark.read(),
    writeMark: (lastKey) => mark.write(lastKey),
  };
};
