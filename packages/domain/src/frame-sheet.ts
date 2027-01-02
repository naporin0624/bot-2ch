// The frame sheet of a video attachment (issue #6, specs/video-frames.qnt). fetch_attachment shows a stored sheet,
// treats a failure marker as "no frames" and otherwise claims the in-flight marker, so Media is asked at most once.
// Every frames/ object lives under the attachment's key and goes with it (purge, and the file sweep's ownership).

/** Same as fetch_attachment's inline image cap: a bigger sheet is not shown, so it is recorded as failed. */
export const FRAME_SHEET_MAX_BYTES = 3 * 1024 * 1024;

/** A claim older than this belongs to a make that died, stopped before Media or could not save; ctx.waitUntil gives a make at most 30 s after the response. */
export const FRAME_CLAIM_TTL_MS = 60_000;

/** Makes (takeovers of left claims included) before a 'died' marker stops them. */
export const FRAME_MAX_ATTEMPTS = 3;

/** A 'media' or 'died' marker may be a transient failure (5xx, rate or beta limits): the video is tried again after this. */
export const FRAME_FAILURE_RETRY_MS = 24 * 60 * 60 * 1000;

/** Why there are no frames. Only 'oversize' is permanent. */
export type FailureReason = 'media' | 'oversize' | 'died';

/** The reason in the marker's metadata; anything else (an older marker) counts as a retryable Media failure. */
export const parseReason = (raw: string | undefined): FailureReason => {
  switch (raw) {
    case 'oversize':
    case 'died':
      return raw;
    default:
      return 'media';
  }
};

export const markerBlocks = (marker: { readonly reason: FailureReason; readonly uploadedAt: number }, now: number): boolean =>
  marker.reason === 'oversize' || now - marker.uploadedAt < FRAME_FAILURE_RETRY_MS;

const FRAMES = '/frames/';

export type FrameKeys = { readonly sheet: string; readonly marker: string; readonly making: string };

export const frameKeys = (r2Key: string): FrameKeys => ({ sheet: `${r2Key}${FRAMES}0.jpg`, marker: `${r2Key}${FRAMES}none`, making: `${r2Key}${FRAMES}making` });

export type KeyParent = { readonly kind: 'object' | 'frame'; readonly parent: string };

/** A frames/ key names its attachment key; any other key is its own. */
export const parentOf = (key: string): KeyParent => {
  const at = key.indexOf(FRAMES);
  if (at === -1 || at + FRAMES.length === key.length) return { kind: 'object', parent: key };
  return { kind: 'frame', parent: key.slice(0, at) };
};

/** An attachments row as the file sweep reads it. */
export type OwnerRow = { readonly r2Key: string; readonly objectDeletedAt: number | undefined };

const ownsKey = (key: string, rows: ReadonlyMap<string, OwnerRow>): boolean => {
  const { kind, parent } = parentOf(key);
  const row = rows.get(parent);
  if (row === undefined) return false;
  return kind === 'object' || row.objectDeletedAt === undefined;
};

/** The keys a row holds; frames/ keys only while the row's object is live, so a sheet saved after a purge is swept. */
export const ownedKeys = (keys: readonly string[], rows: readonly OwnerRow[]): ReadonlySet<string> => {
  const byKey = new Map(rows.map((row) => [row.r2Key, row]));
  return new Set(keys.filter((key) => ownsKey(key, byKey)));
};

// --- the sheet automaton (specs/video-frames.qnt) ---

/** `saved`: in R2, with the claim still to release. */
type Save = 'pending' | 'saved' | 'done';

export type FrameSheet =
  | { readonly kind: 'absent' }
  /** A make holds the in-flight claim: this fetch's (self, it runs the make) or a racing fetch's (other). */
  | { readonly kind: 'making'; readonly holder: 'self' | 'other' }
  | { readonly kind: 'stored'; readonly save: Save }
  | { readonly kind: 'failed'; readonly reason: FailureReason; readonly save: Save };

export type FrameSheetEvent =
  /** The conditional put of the claim won; `attempt` counts takeovers of left claims (1 = a fresh claim). */
  | { readonly kind: 'claimed'; readonly attempt: number }
  /** A racing fetch holds the claim. */
  | { readonly kind: 'claimLost' }
  /** Media made a sheet of `bytes`. */
  | { readonly kind: 'made'; readonly bytes: number }
  /** Media refused the video. */
  | { readonly kind: 'mediaFailed' }
  /** The video was gone or R2 failed before Media was asked: nothing is saved, the claim waits for its TTL. */
  | { readonly kind: 'abandoned' }
  /** The sheet or the marker reached R2. */
  | { readonly kind: 'saved' }
  /** It did not: as after `abandoned`, the claim waits for its TTL, so the attempt counts. */
  | { readonly kind: 'saveFailed' }
  /** The claim was given back, or its TTL will free it. */
  | { readonly kind: 'released' };

export type FrameSheetEffect = { readonly kind: 'make' } | { readonly kind: 'saveSheet' } | { readonly kind: 'saveMarker'; readonly reason: FailureReason } | { readonly kind: 'release' };

/** `marker` is the reason of a marker that still blocks (markerBlocks), or undefined. */
export const fromStored = (found: { readonly sheet: boolean; readonly marker: FailureReason | undefined; readonly making: boolean }): FrameSheet => {
  if (found.sheet) return { kind: 'stored', save: 'done' };
  if (found.marker !== undefined) return { kind: 'failed', reason: found.marker, save: 'done' };
  if (found.making) return { kind: 'making', holder: 'other' };
  return { kind: 'absent' };
};

const fromAbsent = (state: FrameSheet, event: FrameSheetEvent): FrameSheet => {
  switch (event.kind) {
    case 'claimed':
      return event.attempt > FRAME_MAX_ATTEMPTS ? { kind: 'failed', reason: 'died', save: 'pending' } : { kind: 'making', holder: 'self' };
    case 'claimLost':
      return { kind: 'making', holder: 'other' };
    case 'made':
    case 'mediaFailed':
    case 'abandoned':
    case 'saved':
    case 'saveFailed':
    case 'released':
      return state;
    default: {
      const _exhaustive: never = event;
      return _exhaustive;
    }
  }
};

const fromMaking = (state: FrameSheet, event: FrameSheetEvent): FrameSheet => {
  switch (event.kind) {
    case 'made':
      return event.bytes > FRAME_SHEET_MAX_BYTES ? { kind: 'failed', reason: 'oversize', save: 'pending' } : { kind: 'stored', save: 'pending' };
    case 'mediaFailed':
      return { kind: 'failed', reason: 'media', save: 'pending' };
    case 'abandoned':
      return { kind: 'absent' };
    case 'claimed':
    case 'claimLost':
    case 'saved':
    case 'saveFailed':
    case 'released':
      return state;
    default: {
      const _exhaustive: never = event;
      return _exhaustive;
    }
  }
};

type Saving = Extract<FrameSheet, { kind: 'stored' | 'failed' }>;

const fromSaving = (state: Saving, event: FrameSheetEvent): FrameSheet => {
  switch (state.save) {
    case 'pending':
      if (event.kind === 'saveFailed') return { kind: 'absent' };
      return event.kind === 'saved' ? { ...state, save: 'saved' } : state;
    case 'saved':
      return event.kind === 'released' ? { ...state, save: 'done' } : state;
    case 'done':
      return state;
    default: {
      const _exhaustive: never = state.save;
      return _exhaustive;
    }
  }
};

export const transition = (state: FrameSheet, event: FrameSheetEvent): FrameSheet => {
  switch (state.kind) {
    case 'absent':
      return fromAbsent(state, event);
    case 'making':
      return state.holder === 'self' ? fromMaking(state, event) : state;
    case 'stored':
    case 'failed':
      return fromSaving(state, event);
    default: {
      const _exhaustive: never = state;
      return _exhaustive;
    }
  }
};

const savingFx = (save: Save, effect: FrameSheetEffect): readonly FrameSheetEffect[] => {
  switch (save) {
    case 'pending':
      return [effect];
    case 'saved':
      return [{ kind: 'release' }];
    case 'done':
      return [];
    default: {
      const _exhaustive: never = save;
      return _exhaustive;
    }
  }
};

/** At most one effect: its outcome is the next event. */
export const fx = (state: FrameSheet): readonly FrameSheetEffect[] => {
  switch (state.kind) {
    case 'absent':
      return [];
    case 'making':
      return state.holder === 'self' ? [{ kind: 'make' }] : [];
    case 'stored':
      return savingFx(state.save, { kind: 'saveSheet' });
    case 'failed':
      return savingFx(state.save, { kind: 'saveMarker', reason: state.reason });
    default: {
      const _exhaustive: never = state;
      return _exhaustive;
    }
  }
};
