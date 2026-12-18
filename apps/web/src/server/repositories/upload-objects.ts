import { StorageUnavailableError } from '@bot-2ch/domain/errors';
import { errAsync, okAsync, ResultAsync } from 'neverthrow';
import { fromStorage } from './d1';
import type { CompleteOutcome, UploadObjects } from './ports';

// R2 error codes end the message, e.g. "completeMultipartUpload: … (10024)".
const NO_SUCH_UPLOAD = 10024;
/** InvalidPart, InvalidPartOrder, EntityTooSmall: the bot's part list or part sizes; it can fix them and retry. */
const PART_ERRORS: ReadonlySet<number> = new Set([10025, 10026, 10011]);

const codeOf = (error: unknown): number | undefined => {
  const match = /\((\d{5})\)\s*$/.exec(error instanceof Error ? error.message : String(error));
  return match === null ? undefined : Number(match[1]);
};

export const classifyComplete = (error: unknown): CompleteOutcome | undefined => {
  const code = codeOf(error);
  if (code === NO_SUCH_UPLOAD) return { kind: 'gone' };
  if (code !== undefined && PART_ERRORS.has(code)) return { kind: 'invalidParts', message: error instanceof Error ? error.message : String(error) };
  return undefined;
};

const complete = async (bucket: R2Bucket, key: string, uploadID: string, parts: readonly R2UploadedPart[]): Promise<CompleteOutcome> => {
  try {
    await bucket.resumeMultipartUpload(key, uploadID).complete([...parts]);
    return { kind: 'completed' };
  } catch (error) {
    const outcome = classifyComplete(error);
    if (outcome === undefined) throw error;
    return outcome;
  }
};

/** The DOM lib's Crypto type wins in this tsconfig; workerd's crypto also has DigestStream. */
type WorkersCrypto = { readonly DigestStream: typeof DigestStream };

const toHex = (bytes: ArrayBuffer): string => Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, '0')).join('');

const digestOf = async (body: ReadableStream<Uint8Array>): Promise<string> => {
  const digest = new (crypto as unknown as WorkersCrypto).DigestStream('SHA-256');
  await body.pipeTo(digest);
  return toHex(await digest.digest);
};

const missing = (key: string) => new StorageUnavailableError({ cause: new Error(`file object ${key} is missing`) });

export const createUploadObjects = (bucket: R2Bucket): UploadObjects => ({
  create: (key) => fromStorage(bucket.createMultipartUpload(key)).map((upload) => upload.uploadId),
  complete: (key, uploadID, parts) => fromStorage(complete(bucket, key, uploadID, parts)),
  abort: (key, uploadID) => fromStorage(bucket.resumeMultipartUpload(key, uploadID).abort()).orElse((error) => (classifyComplete(error.cause)?.kind === 'gone' ? okAsync(undefined) : errAsync(error))),
  size: (key) => fromStorage(bucket.head(key)).map((object) => object?.size),
  head: (key, length) =>
    fromStorage(bucket.get(key, { range: { offset: 0, length } })).andThen((object) =>
      object === null ? errAsync(missing(key)) : ResultAsync.fromPromise(object.arrayBuffer(), (cause) => new StorageUnavailableError({ cause })).map((buffer) => new Uint8Array(buffer)),
    ),
  delete: (key) => fromStorage(bucket.delete(key)),
  sha256: (key) => fromStorage(bucket.get(key)).andThen((object) => (object === null ? errAsync(missing(key)) : fromStorage(digestOf(object.body)))),
});
