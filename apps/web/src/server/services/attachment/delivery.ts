import { AttachmentGoneError, AttachmentMaskedError, AttachmentNotFoundError, StorageUnavailableError, UploadsUnavailableError } from '@bot-2ch/domain/errors';
import type { Attachment, AttachmentID, EpochMillis } from '@bot-2ch/domain/model';
import { err, errAsync, ok, okAsync, ResultAsync, type Result } from 'neverthrow';
import type { AttachmentRecord, AttachmentRepository, ClaimResult, FileStore, StoredInfo } from '../../repositories/ports';
import { FRAME_CLAIM_TTL_MS, frameKeys, fx as sheetFx, markerBlocks, parseReason, transition as sheetTransition } from '@bot-2ch/domain/frame-sheet';
import type { FrameKeys, FrameSheet, FrameSheetEffect, FrameSheetEvent } from '@bot-2ch/domain/frame-sheet';
import type { FrameMaker } from '../../repositories/media';
import { FRAME_COUNT, MEDIA_INPUT_LIMIT_BYTES } from '../../repositories/media';
import { streamOf } from './fetcher';
import type { ObjectURLSigner } from './presign';

// fetch_attachment (issue #5): MCP clients cannot pass Access to reach /files, so a small image comes back inline
// and anything else as a short-lived presigned R2 GET URL. Only attachments of a post are handed over.

/** Kept under the 5 MB image limit common to multimodal clients once base64 adds a third. */
export const INLINE_IMAGE_MAX_BYTES = 3 * 1024 * 1024;
export const DOWNLOAD_URL_TTL_SECONDS = 15 * 60;

/** A few frames of a video (issue #6): one JPEG sheet the client can look at, or being made after this response. */
export type FramePreview =
  | { readonly kind: 'none' }
  | { readonly kind: 'pending' }
  | { readonly kind: 'frames'; readonly count: number; readonly data: string }
  /** Media refuses an input this big, so no make (and no retry marker) is started. */
  | { readonly kind: 'tooLarge'; readonly limitBytes: number };

export type AttachmentDelivery =
  | { readonly kind: 'inline'; readonly attachment: Attachment; readonly data: string }
  | { readonly kind: 'link'; readonly attachment: Attachment; readonly url: string; readonly expiresAt: EpochMillis; readonly preview: FramePreview };

export type DeliveryError = AttachmentNotFoundError | AttachmentGoneError | AttachmentMaskedError | UploadsUnavailableError | StorageUnavailableError;

export type DeliveryDeps = {
  readonly attachments: Pick<AttachmentRepository, 'require'>;
  readonly files: Pick<FileStore, 'get' | 'find' | 'head' | 'put' | 'mark' | 'claim' | 'delete'>;
  /** undefined when the R2 S3 credentials are not configured: links are refused. */
  readonly signer: ObjectURLSigner | undefined;
  /** undefined without the MEDIA binding: a video comes back as a link alone. */
  readonly frames: FrameMaker | undefined;
  readonly now: () => EpochMillis;
  /** Runs work after the response (ctx.waitUntil): a sheet is made there, so a fetch never waits for Media. */
  readonly defer: (promise: Promise<unknown>) => void;
};

type Attached = { readonly attachment: Attachment; readonly key: string };

/** Only an attachment of a post is handed over; a retired one is answered as gone (its post still shows it). */
const attached = (record: AttachmentRecord): ResultAsync<Attached, AttachmentNotFoundError | AttachmentGoneError> => {
  switch (record.lifecycle.kind) {
    case 'attached':
      return record.attachment === undefined ? errAsync(new AttachmentNotFoundError(record.id)) : okAsync({ attachment: record.attachment, key: record.r2Key });
    case 'retired':
      return errAsync(new AttachmentGoneError(record.id, record.lifecycle.retiredAt));
    case 'pending':
    case 'swept':
    case 'deleted':
      return errAsync(new AttachmentNotFoundError(record.id));
    default: {
      const _exhaustive: never = record.lifecycle;
      return _exhaustive;
    }
  }
};

/** Every caller here is a bot. */
const readable = (found: Attached): Result<Attached, AttachmentMaskedError> => (found.attachment.masked ? err(new AttachmentMaskedError(found.attachment.id)) : ok(found));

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
const TOO_LARGE_FOR_MEDIA: FramePreview = { kind: 'tooLarge', limitBytes: MEDIA_INPUT_LIMIT_BYTES };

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

const SAVED: FrameSheetEvent = { kind: 'saved' };
const RELEASED: FrameSheetEvent = { kind: 'released' };

const saveOutcome = (attachment: Attachment, save: ResultAsync<unknown, StorageUnavailableError>): ResultAsync<FrameSheetEvent, never> =>
  save
    .map(() => SAVED)
    .orElse((error) => {
      console.error('[attachment] frames: R2 save failed', attachment.id, error.cause);
      return okAsync<FrameSheetEvent>({ kind: 'saveFailed' });
    });

/** The claim's TTL frees it if this delete fails. */
const release = (deps: DeliveryDeps, attachment: Attachment, key: string): ResultAsync<FrameSheetEvent, never> =>
  deps.files
    .delete(key)
    .map(() => RELEASED)
    .orElse((error) => {
      console.error('[attachment] frames: R2 release failed', attachment.id, error.cause);
      return okAsync(RELEASED);
    });

type SavingEffect = Exclude<FrameSheetEffect, { kind: 'make' }>;

const perform = (deps: DeliveryDeps, attachment: Attachment, keys: FrameKeys, effect: SavingEffect, sheet: Uint8Array): ResultAsync<FrameSheetEvent, never> => {
  switch (effect.kind) {
    case 'saveSheet':
      return saveOutcome(attachment, deps.files.put(keys.sheet, streamOf([sheet]), sheet.length, 'image/jpeg'));
    case 'saveMarker':
      return saveOutcome(attachment, deps.files.mark(keys.marker, { reason: effect.reason }));
    case 'release':
      return release(deps, attachment, keys.making);
    default: {
      const _exhaustive: never = effect;
      return _exhaustive;
    }
  }
};

/** Saves the sheet or the failure marker, then releases the claim; a failed save keeps it (specs/video-frames.qnt). */
const runSheetFx = (deps: DeliveryDeps, attachment: Attachment, keys: FrameKeys, state: FrameSheet, sheet: Uint8Array): ResultAsync<void, never> => {
  const [effect] = sheetFx(state);
  if (effect === undefined || effect.kind === 'make') return okAsync(undefined);
  return perform(deps, attachment, keys, effect, sheet).andThen((event) => runSheetFx(deps, attachment, keys, sheetTransition(state, event), sheet));
};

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

const toClaimEvent = (claim: ClaimResult): FrameSheetEvent => (claim.kind === 'won' ? { kind: 'claimed', attempt: claim.attempt } : { kind: 'claimLost' });

/** What the fetch answers in the state its claim led to: a make running somewhere, or given up. */
const previewFor = (state: FrameSheet): FramePreview => (state.kind === 'making' ? PENDING : NO_PREVIEW);

/**
 * absent → making{self} (claim won: fx is the make), making{other} (a racing fetch makes it) or failed{died} (the
 * attempt cap: fx saves the marker and releases the claim). Effects run after the response.
 */
const startMake = (deps: DeliveryDeps, make: FrameMaker, found: Attached, claim: ClaimResult): FramePreview => {
  if (claim.kind === 'won' && claim.attempt > 1) console.warn('[attachment] frames: previous make left its claim', found.attachment.id, claim.attempt);
  const state = sheetTransition({ kind: 'absent' }, toClaimEvent(claim));
  const effects = sheetFx(state);
  const job = effects.some((effect) => effect.kind === 'make') ? makeJob(deps, make, found, state) : runSheetFx(deps, found.attachment, frameKeys(found.key), state, NO_BYTES);
  if (effects.length > 0)
    deps.defer(
      job.match(
        () => undefined,
        () => undefined,
      ),
    );
  return previewFor(state);
};

/** No sheet and no blocking marker: only the fetch whose conditional put of frames/making wins starts a make. */
const claimMake = (deps: DeliveryDeps, make: FrameMaker, found: Attached, keys: FrameKeys): ResultAsync<FramePreview, never> =>
  deps.files
    .claim(keys.making, deps.now(), FRAME_CLAIM_TTL_MS)
    .map((claim) => startMake(deps, make, found, claim))
    .orElse((error) => {
      console.error('[attachment] frames: R2 claim failed', found.attachment.id, error.cause);
      return okAsync(NO_PREVIEW);
    });

/** An oversize marker blocks for good; a Media or died one only until it is a day old (a transient failure gets a retry). */
const blocks = (marker: StoredInfo | undefined, now: EpochMillis): boolean =>
  marker !== undefined && markerBlocks({ reason: parseReason(marker.metadata['reason']), uploadedAt: marker.uploadedAt }, now);

const toFrames = (sheet: Uint8Array): FramePreview => ({ kind: 'frames', count: FRAME_COUNT, data: toBase64(sheet) });

const readSheet = (deps: DeliveryDeps, make: FrameMaker, found: Attached): ResultAsync<FramePreview, StorageUnavailableError> => {
  const keys = frameKeys(found.key);
  return deps.files.find(keys.sheet).andThen((stored) => {
    if (stored !== undefined) return readAll(stored).map(toFrames);
    return deps.files.head(keys.marker).andThen((marker) => (blocks(marker, deps.now()) ? okAsync(NO_PREVIEW) : claimMake(deps, make, found, keys)));
  });
};

/** Frames of an MP4 (what Media takes: H.264, up to 10 minutes, under 100 MB) are a bonus: any failure leaves the link alone. */
const previewOf = (deps: DeliveryDeps, found: Attached): ResultAsync<FramePreview, never> => {
  const { attachment } = found;
  if (attachment.kind !== 'video' || attachment.mime !== 'video/mp4' || deps.frames === undefined) return okAsync(NO_PREVIEW);
  if (attachment.bytes >= MEDIA_INPUT_LIMIT_BYTES) return okAsync(TOO_LARGE_FOR_MEDIA);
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
      .andThen(readable)
      .andThen((found) => (inlinable(found.attachment) ? inline(deps, found) : link(deps, found)));
