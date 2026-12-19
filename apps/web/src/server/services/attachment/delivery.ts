import { AttachmentNotFoundError, StorageUnavailableError, UploadsUnavailableError } from '@bot-2ch/domain/errors';
import type { Attachment, AttachmentID, EpochMillis } from '@bot-2ch/domain/model';
import { errAsync, okAsync, ResultAsync } from 'neverthrow';
import type { AttachmentRecord, AttachmentRepository, FileStore } from '../../repositories/ports';
import { FRAME_CLAIM_TTL_MS, frameKeys, fx as sheetFx, transition as sheetTransition } from '@bot-2ch/domain/frame-sheet';
import type { FrameKeys, FrameSheet, FrameSheetEvent } from '@bot-2ch/domain/frame-sheet';
import type { FrameMaker } from '../../repositories/media';
import { FRAME_COUNT } from '../../repositories/media';
import { streamOf } from './fetcher';
import type { ObjectURLSigner } from './presign';

// fetch_attachment (issue #5): MCP clients cannot pass Access to reach /files, so a small image comes back inline
// and anything else as a short-lived presigned R2 GET URL. Only attachments of a post are handed over.

/** Kept under the 5 MB image limit common to multimodal clients once base64 adds a third. */
export const INLINE_IMAGE_MAX_BYTES = 3 * 1024 * 1024;
export const DOWNLOAD_URL_TTL_SECONDS = 15 * 60;

/** A few frames of a video (issue #6): one JPEG sheet the client can look at, or being made after this response. */
export type FramePreview = { readonly kind: 'none' } | { readonly kind: 'pending' } | { readonly kind: 'frames'; readonly count: number; readonly data: string };

export type AttachmentDelivery =
  | { readonly kind: 'inline'; readonly attachment: Attachment; readonly data: string }
  | { readonly kind: 'link'; readonly attachment: Attachment; readonly url: string; readonly expiresAt: EpochMillis; readonly preview: FramePreview };

export type DeliveryError = AttachmentNotFoundError | UploadsUnavailableError | StorageUnavailableError;

export type DeliveryDeps = {
  readonly attachments: Pick<AttachmentRepository, 'require'>;
  readonly files: Pick<FileStore, 'get' | 'find' | 'has' | 'put' | 'claim' | 'delete'>;
  /** undefined when the R2 S3 credentials are not configured: links are refused. */
  readonly signer: ObjectURLSigner | undefined;
  /** undefined without the MEDIA binding: a video comes back as a link alone. */
  readonly frames: FrameMaker | undefined;
  readonly now: () => EpochMillis;
  /** Runs work after the response (ctx.waitUntil): a sheet is made there, so a fetch never waits for Media. */
  readonly defer: (promise: Promise<unknown>) => void;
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
const PENDING: FramePreview = { kind: 'pending' };
const MARKER_BODY = new TextEncoder().encode('no frames');

/** What a make produced; only a made sheet carries bytes. */
type Outcome = { readonly kind: 'made'; readonly sheet: Uint8Array } | { readonly kind: 'mediaFailed' } | { readonly kind: 'abandoned' };

const ABANDONED: Outcome = { kind: 'abandoned' };
const NO_BYTES = new Uint8Array(0);

const toEvent = (outcome: Outcome): FrameSheetEvent => (outcome.kind === 'made' ? { kind: 'made', bytes: outcome.sheet.length } : outcome);

const fromVideo = (make: FrameMaker, attachment: Attachment, video: ReadableStream<Uint8Array>): ResultAsync<Outcome, never> =>
  make(video)
    .andThen(readAll)
    .map((sheet): Outcome => ({ kind: 'made', sheet }))
    .orElse((error) => {
      console.error('[attachment] frames: Media failed', attachment.id, error.cause);
      return okAsync<Outcome>({ kind: 'mediaFailed' });
    });

/** A video already gone (a purge raced this fetch) is expected: nothing is recorded or logged. */
const outcomeOf = (deps: DeliveryDeps, make: FrameMaker, { attachment, key }: Attached): ResultAsync<Outcome, never> =>
  deps.files
    .find(key)
    .andThen((video) => (video === undefined ? okAsync(ABANDONED) : fromVideo(make, attachment, video)))
    .orElse((error) => {
      console.error('[attachment] frames: R2 read failed', attachment.id, error.cause);
      return okAsync(ABANDONED);
    });

const save = (deps: DeliveryDeps, attachment: Attachment, key: string, bytes: Uint8Array, mime: string): ResultAsync<void, never> =>
  deps.files
    .put(key, streamOf([bytes]), bytes.length, mime)
    .map(() => undefined)
    .orElse((error) => {
      console.error('[attachment] frames: R2 save failed', attachment.id, error.cause);
      return okAsync(undefined);
    });

/** The claim's TTL frees it if this delete fails. */
const release = (deps: DeliveryDeps, attachment: Attachment, key: string): ResultAsync<void, never> =>
  deps.files.delete(key).orElse((error) => {
    console.error('[attachment] frames: R2 release failed', attachment.id, error.cause);
    return okAsync(undefined);
  });

/** fx(state) after a make: save the sheet or the failure marker, then release the claim (specs/video-frames.qnt). */
const runSheetFx = (deps: DeliveryDeps, attachment: Attachment, keys: FrameKeys, state: FrameSheet, sheet: Uint8Array): ResultAsync<void, never> =>
  sheetFx(state).reduce<ResultAsync<void, never>>((acc, effect) => {
    switch (effect.kind) {
      case 'make':
        return acc;
      case 'saveSheet':
        return acc.andThen(() => save(deps, attachment, keys.sheet, sheet, 'image/jpeg'));
      case 'saveMarker':
        return acc.andThen(() => save(deps, attachment, keys.marker, MARKER_BODY, 'text/plain'));
      case 'release':
        return acc.andThen(() => release(deps, attachment, keys.making));
      default: {
        const _exhaustive: never = effect;
        return _exhaustive;
      }
    }
  }, okAsync(undefined));

const warnOversize = (attachment: Attachment, outcome: Outcome, next: FrameSheet): void => {
  if (outcome.kind === 'made' && next.kind === 'failed') console.warn('[attachment] frames: sheet over the cap', attachment.id, outcome.sheet.length);
};

/** The make of the fetch that won the claim: runs after the response. */
const makeJob = (deps: DeliveryDeps, make: FrameMaker, found: Attached, making: FrameSheet): ResultAsync<void, never> =>
  outcomeOf(deps, make, found).andThen((outcome) => {
    const next = sheetTransition(making, toEvent(outcome));
    warnOversize(found.attachment, outcome, next);
    return runSheetFx(deps, found.attachment, frameKeys(found.key), next, outcome.kind === 'made' ? outcome.sheet : NO_BYTES);
  });

/** absent → making{self} (claim won: fx is the make, run after the response) or making{other} (a racing fetch makes it). */
const startMake = (deps: DeliveryDeps, make: FrameMaker, found: Attached, won: boolean): FramePreview => {
  const making = sheetTransition({ kind: 'absent' }, won ? { kind: 'claimed' } : { kind: 'claimLost' });
  for (const effect of sheetFx(making)) {
    if (effect.kind === 'make')
      deps.defer(
        makeJob(deps, make, found, making).match(
          () => undefined,
          () => undefined,
        ),
      );
  }
  return PENDING;
};

/** No sheet and no marker: only the fetch whose conditional put of frames/making wins starts a make. */
const claimMake = (deps: DeliveryDeps, make: FrameMaker, found: Attached, keys: FrameKeys): ResultAsync<FramePreview, never> =>
  deps.files
    .claim(keys.making, deps.now(), FRAME_CLAIM_TTL_MS)
    .map((won) => startMake(deps, make, found, won))
    .orElse((error) => {
      console.error('[attachment] frames: R2 claim failed', found.attachment.id, error.cause);
      return okAsync(NO_PREVIEW);
    });

const toFrames = (sheet: Uint8Array): FramePreview => ({ kind: 'frames', count: FRAME_COUNT, data: toBase64(sheet) });

const readSheet = (deps: DeliveryDeps, make: FrameMaker, found: Attached): ResultAsync<FramePreview, StorageUnavailableError> => {
  const keys = frameKeys(found.key);
  return deps.files.find(keys.sheet).andThen((stored) => {
    if (stored !== undefined) return readAll(stored).map(toFrames);
    return deps.files.has(keys.marker).andThen((marked) => (marked ? okAsync(NO_PREVIEW) : claimMake(deps, make, found, keys)));
  });
};

/** Frames of an MP4 (what Media takes: H.264, up to 10 minutes) are a bonus: any failure leaves the link alone. */
const previewOf = (deps: DeliveryDeps, found: Attached): ResultAsync<FramePreview, never> => {
  const { attachment } = found;
  if (attachment.kind !== 'video' || attachment.mime !== 'video/mp4' || deps.frames === undefined) return okAsync(NO_PREVIEW);
  return readSheet(deps, deps.frames, found).orElse((error) => {
    console.error('[attachment] frames: R2 read failed', attachment.id, error.cause);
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
