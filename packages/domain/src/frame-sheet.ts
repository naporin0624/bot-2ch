// The frame sheet of a video attachment (issue #6, specs/video-frames.qnt). fetch_attachment shows a stored sheet,
// treats a failure marker as "no frames" and otherwise claims the in-flight marker, so Media is asked at most once.
// Every frames/ object lives under the attachment's key and goes with it (purge, and the file sweep's ownership).

/** Same as fetch_attachment's inline image cap: a bigger sheet is not shown, so it is recorded as failed. */
export const FRAME_SHEET_MAX_BYTES = 3 * 1024 * 1024;

/** A claim older than this belongs to a make that died; ctx.waitUntil gives a make at most 30 s after the response. */
export const FRAME_CLAIM_TTL_MS = 60_000;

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

export type FrameSheet =
  | { readonly kind: 'absent' }
  /** A make holds the in-flight claim: this fetch's (self, it runs the make) or a racing fetch's (other). */
  | { readonly kind: 'making'; readonly holder: 'self' | 'other' }
  /** This fetch's make stopped before Media (the video gone, R2 failing): only the claim is released. */
  | { readonly kind: 'abandoned' }
  | { readonly kind: 'stored'; readonly save: 'pending' | 'done' }
  | { readonly kind: 'failed'; readonly save: 'pending' | 'done' };

export type FrameSheetEvent =
  /** The conditional put of the claim won: this fetch makes the sheet. */
  | { readonly kind: 'claimed' }
  /** A racing fetch holds the claim. */
  | { readonly kind: 'claimLost' }
  /** Media made a sheet of `bytes`. */
  | { readonly kind: 'made'; readonly bytes: number }
  /** Media refused the video. */
  | { readonly kind: 'mediaFailed' }
  /** The video was gone or R2 failed before Media was asked: nothing is recorded. */
  | { readonly kind: 'abandoned' }
  /** The effects of the state reached R2. */
  | { readonly kind: 'saved' };

export type FrameSheetEffect = { readonly kind: 'make' } | { readonly kind: 'saveSheet' } | { readonly kind: 'saveMarker' } | { readonly kind: 'release' };

export const fromStored = (found: { readonly sheet: boolean; readonly marker: boolean; readonly making: boolean }): FrameSheet => {
  if (found.sheet) return { kind: 'stored', save: 'done' };
  if (found.marker) return { kind: 'failed', save: 'done' };
  if (found.making) return { kind: 'making', holder: 'other' };
  return { kind: 'absent' };
};

const fromAbsent = (state: FrameSheet, event: FrameSheetEvent): FrameSheet => {
  switch (event.kind) {
    case 'claimed':
      return { kind: 'making', holder: 'self' };
    case 'claimLost':
      return { kind: 'making', holder: 'other' };
    case 'made':
    case 'mediaFailed':
    case 'abandoned':
    case 'saved':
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
      return event.bytes > FRAME_SHEET_MAX_BYTES ? { kind: 'failed', save: 'pending' } : { kind: 'stored', save: 'pending' };
    case 'mediaFailed':
      return { kind: 'failed', save: 'pending' };
    case 'abandoned':
      return { kind: 'abandoned' };
    case 'claimed':
    case 'claimLost':
    case 'saved':
      return state;
    default: {
      const _exhaustive: never = event;
      return _exhaustive;
    }
  }
};

const fromSaving = (state: Extract<FrameSheet, { kind: 'stored' | 'failed' }>, event: FrameSheetEvent): FrameSheet => (event.kind === 'saved' ? { ...state, save: 'done' } : state);

export const transition = (state: FrameSheet, event: FrameSheetEvent): FrameSheet => {
  switch (state.kind) {
    case 'absent':
      return fromAbsent(state, event);
    case 'making':
      return state.holder === 'self' ? fromMaking(state, event) : state;
    case 'abandoned':
      return event.kind === 'saved' ? { kind: 'absent' } : state;
    case 'stored':
    case 'failed':
      return fromSaving(state, event);
    default: {
      const _exhaustive: never = state;
      return _exhaustive;
    }
  }
};

export const fx = (state: FrameSheet): readonly FrameSheetEffect[] => {
  switch (state.kind) {
    case 'absent':
      return [];
    case 'making':
      return state.holder === 'self' ? [{ kind: 'make' }] : [];
    case 'abandoned':
      return [{ kind: 'release' }];
    case 'stored':
      return state.save === 'pending' ? [{ kind: 'saveSheet' }, { kind: 'release' }] : [];
    case 'failed':
      return state.save === 'pending' ? [{ kind: 'saveMarker' }, { kind: 'release' }] : [];
    default: {
      const _exhaustive: never = state;
      return _exhaustive;
    }
  }
};
