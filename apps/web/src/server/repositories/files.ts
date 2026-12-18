import { StorageUnavailableError } from '@bot-2ch/domain/errors';
import { errAsync, okAsync } from 'neverthrow';
import { fromStorage } from './d1';
import type { FileStore, StoredObject } from './ports';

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
  get: (key) =>
    fromStorage(bucket.get(key)).andThen((object) => (object === null ? errAsync(new StorageUnavailableError({ cause: new Error(`file object ${key} is missing`) })) : okAsync(object.body))),
  delete: (key) => fromStorage(bucket.delete(key)),
});
