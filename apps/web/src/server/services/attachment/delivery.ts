import { AttachmentNotFoundError, StorageUnavailableError, UploadsUnavailableError } from '@bot-2ch/domain/errors';
import type { Attachment, AttachmentID, EpochMillis } from '@bot-2ch/domain/model';
import { errAsync, okAsync, ResultAsync } from 'neverthrow';
import type { AttachmentRecord, AttachmentRepository, FileStore } from '../../repositories/ports';
import type { FrameMaker } from '../../repositories/media';
import { FRAME_COUNT } from '../../repositories/media';
import { streamOf } from './fetcher';
import { frameKey } from './frame-key';
import type { ObjectURLSigner } from './presign';

// fetch_attachment (issue #5): MCP clients cannot pass Access to reach /files, so a small image comes back inline
// and anything else as a short-lived presigned R2 GET URL. Only attachments of a post are handed over.

/** Kept under the 5 MB image limit common to multimodal clients once base64 adds a third. */
export const INLINE_IMAGE_MAX_BYTES = 3 * 1024 * 1024;
export const DOWNLOAD_URL_TTL_SECONDS = 15 * 60;

/** A few frames of a video (issue #6), as one JPEG sheet the client can look at. */
export type FramePreview = { readonly kind: 'none' } | { readonly kind: 'frames'; readonly count: number; readonly data: string };

export type AttachmentDelivery =
  | { readonly kind: 'inline'; readonly attachment: Attachment; readonly data: string }
  | { readonly kind: 'link'; readonly attachment: Attachment; readonly url: string; readonly expiresAt: EpochMillis; readonly preview: FramePreview };

export type DeliveryError = AttachmentNotFoundError | UploadsUnavailableError | StorageUnavailableError;

export type DeliveryDeps = {
  readonly attachments: Pick<AttachmentRepository, 'require'>;
  readonly files: Pick<FileStore, 'get' | 'find' | 'put'>;
  /** undefined when the R2 S3 credentials are not configured: links are refused. */
  readonly signer: ObjectURLSigner | undefined;
  /** undefined without the MEDIA binding: a video comes back as a link alone. */
  readonly frames: FrameMaker | undefined;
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

const NO_PREVIEW: FramePreview = { kind: 'none' };

/** Stores a new sheet; a failed put only costs a remake next time. */
const keep = (deps: DeliveryDeps, key: string, sheet: Uint8Array): ResultAsync<Uint8Array, never> =>
  deps.files
    .put(key, streamOf([sheet]), sheet.length, 'image/jpeg')
    .map(() => sheet)
    .orElse((error) => {
      console.error('[attachment] failed to store a frame sheet', key, error.cause);
      return okAsync(sheet);
    });

const makeSheet = (deps: DeliveryDeps, make: FrameMaker, key: string): ResultAsync<Uint8Array, StorageUnavailableError> =>
  deps.files
    .get(key, undefined)
    .andThen(make)
    .andThen(readAll)
    .andThen((sheet) => (sheet.length > INLINE_IMAGE_MAX_BYTES ? okAsync(sheet) : keep(deps, frameKey(key), sheet)));

/** The stored sheet, or a new one made from the video the first time (specs/video-frames.qnt). */
const sheetOf = (deps: DeliveryDeps, make: FrameMaker, key: string): ResultAsync<Uint8Array, StorageUnavailableError> =>
  deps.files.find(frameKey(key)).andThen((stored) => (stored === undefined ? makeSheet(deps, make, key) : readAll(stored)));

const toPreview = (sheet: Uint8Array): FramePreview => (sheet.length > INLINE_IMAGE_MAX_BYTES ? NO_PREVIEW : { kind: 'frames', count: FRAME_COUNT, data: toBase64(sheet) });

/** Frames are a bonus: any failure leaves the link alone. */
const previewOf = (deps: DeliveryDeps, { attachment, key }: Attached): ResultAsync<FramePreview, never> => {
  if (attachment.kind !== 'video' || deps.frames === undefined) return okAsync(NO_PREVIEW);
  return sheetOf(deps, deps.frames, key)
    .map(toPreview)
    .orElse((error) => {
      console.error('[attachment] no frames for a video', attachment.id, error.cause);
      return okAsync(NO_PREVIEW);
    });
};

const link = (deps: DeliveryDeps, found: Attached): ResultAsync<AttachmentDelivery, UploadsUnavailableError | StorageUnavailableError> => {
  if (deps.signer === undefined) return errAsync(new UploadsUnavailableError());
  const expiresAt = deps.now() + DOWNLOAD_URL_TTL_SECONDS * 1000;
  return ResultAsync.fromPromise(deps.signer({ key: found.key, expiresInSeconds: DOWNLOAD_URL_TTL_SECONDS }), (cause) => new StorageUnavailableError({ cause })).andThen((url) =>
    previewOf(deps, found).map((preview): AttachmentDelivery => ({ kind: 'link', attachment: found.attachment, url, expiresAt, preview })),
  );
};

const inlinable = (attachment: Attachment): boolean => attachment.kind === 'image' && attachment.bytes <= INLINE_IMAGE_MAX_BYTES;

export const createDelivery =
  (deps: DeliveryDeps) =>
  (attachmentID: AttachmentID): ResultAsync<AttachmentDelivery, DeliveryError> =>
    deps.attachments
      .require(attachmentID)
      .andThen(attached)
      .andThen((found) => (inlinable(found.attachment) ? inline(deps, found) : link(deps, found)));
