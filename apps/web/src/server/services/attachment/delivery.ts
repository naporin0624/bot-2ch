import { AttachmentNotFoundError, StorageUnavailableError, UploadsUnavailableError } from '@bot-2ch/domain/errors';
import type { Attachment, AttachmentID, EpochMillis } from '@bot-2ch/domain/model';
import { errAsync, okAsync, ResultAsync } from 'neverthrow';
import type { AttachmentRecord, AttachmentRepository, FileStore } from '../../repositories/ports';
import type { ObjectURLSigner } from './presign';

// fetch_attachment (issue #5): MCP clients cannot pass Access to reach /files, so a small image comes back inline
// and anything else as a short-lived presigned R2 GET URL. Only attachments of a post are handed over.

/** Kept under the 5 MB image limit common to multimodal clients once base64 adds a third. */
export const INLINE_IMAGE_MAX_BYTES = 3 * 1024 * 1024;
export const DOWNLOAD_URL_TTL_SECONDS = 15 * 60;

export type AttachmentDelivery =
  | { readonly kind: 'inline'; readonly attachment: Attachment; readonly data: string }
  | { readonly kind: 'link'; readonly attachment: Attachment; readonly url: string; readonly expiresAt: EpochMillis };

export type DeliveryError = AttachmentNotFoundError | UploadsUnavailableError | StorageUnavailableError;

export type DeliveryDeps = {
  readonly attachments: Pick<AttachmentRepository, 'require'>;
  readonly files: Pick<FileStore, 'get'>;
  /** undefined when the R2 S3 credentials are not configured: links are refused. */
  readonly signer: ObjectURLSigner | undefined;
  readonly now: () => EpochMillis;
};

type Attached = { readonly attachment: Attachment; readonly key: string };

const attached = (record: AttachmentRecord): ResultAsync<Attached, AttachmentNotFoundError> =>
  record.lifecycle.kind === 'attached' && record.attachment !== undefined ? okAsync({ attachment: record.attachment, key: record.r2Key }) : errAsync(new AttachmentNotFoundError(record.id));

const BASE64_CHUNK_BYTES = 0x8000;

/** Chunked so a 3 MiB image does not build the binary string one character at a time. */
export const toBase64 = (bytes: Uint8Array): string => {
  let chunks: readonly string[] = [];
  for (let offset = 0; offset < bytes.length; offset = offset + BASE64_CHUNK_BYTES) {
    chunks = [...chunks, String.fromCharCode(...bytes.subarray(offset, offset + BASE64_CHUNK_BYTES))];
  }
  return btoa(chunks.join(''));
};

const readAll = (body: ReadableStream<Uint8Array>): ResultAsync<Uint8Array, StorageUnavailableError> =>
  ResultAsync.fromPromise(new Response(body).arrayBuffer(), (cause) => new StorageUnavailableError({ cause })).map((buffer) => new Uint8Array(buffer));

const inline = (deps: DeliveryDeps, { attachment, key }: Attached): ResultAsync<AttachmentDelivery, StorageUnavailableError> =>
  deps.files
    .get(key, undefined)
    .andThen(readAll)
    .map((bytes) => ({ kind: 'inline', attachment, data: toBase64(bytes) }));

const link = (deps: DeliveryDeps, { attachment, key }: Attached): ResultAsync<AttachmentDelivery, UploadsUnavailableError | StorageUnavailableError> => {
  if (deps.signer === undefined) return errAsync(new UploadsUnavailableError());
  const expiresAt = deps.now() + DOWNLOAD_URL_TTL_SECONDS * 1000;
  return ResultAsync.fromPromise(deps.signer({ key, expiresInSeconds: DOWNLOAD_URL_TTL_SECONDS }), (cause) => new StorageUnavailableError({ cause })).map((url) => ({
    kind: 'link',
    attachment,
    url,
    expiresAt,
  }));
};

const inlinable = (attachment: Attachment): boolean => attachment.kind === 'image' && attachment.bytes <= INLINE_IMAGE_MAX_BYTES;

export const createDelivery =
  (deps: DeliveryDeps) =>
  (attachmentID: AttachmentID): ResultAsync<AttachmentDelivery, DeliveryError> =>
    deps.attachments
      .require(attachmentID)
      .andThen(attached)
      .andThen((found) => (inlinable(found.attachment) ? inline(deps, found) : link(deps, found)));
