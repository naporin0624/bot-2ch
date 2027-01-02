import { describe, expect, it } from 'vitest';
import {
  FRAME_CLAIM_TTL_MS,
  FRAME_FAILURE_RETRY_MS,
  FRAME_MAX_ATTEMPTS,
  FRAME_SHEET_MAX_BYTES,
  frameKeys,
  fromStored,
  fx,
  markerBlocks,
  ownedKeys,
  parentOf,
  parseReason,
  transition,
} from './frame-sheet';
import type { FrameSheet, FrameSheetEvent } from './frame-sheet';

const ID = '01MA6Q9GQJRJ4KDGB39JM0CJBN';
const KEY = `files/${ID}`;
const SHEET = `files/${ID}/frames/0.jpg`;
const MARKER = `files/${ID}/frames/none`;
const MAKING = `files/${ID}/frames/making`;

describe('frameKeys', () => {
  it('puts the sheet, the failure marker and the in-flight claim under the attachment key', () => {
    expect(frameKeys(KEY)).toEqual({ sheet: SHEET, marker: MARKER, making: MAKING });
  });
});

describe('parentOf', () => {
  it.each([SHEET, MARKER, MAKING])('maps %s to its attachment key', (key) => {
    expect(parentOf(key)).toEqual({ kind: 'frame', parent: KEY });
  });

  it.each([KEY, `files/${ID}/frames/`, `files/${ID}x/frames`])('keeps %s as its own key', (key) => {
    expect(parentOf(key)).toEqual({ kind: 'object', parent: key });
  });
});

describe('ownedKeys', () => {
  const live = { r2Key: KEY, objectDeletedAt: undefined };
  const gone = { r2Key: KEY, objectDeletedAt: 5 };

  it('owns an attachment key whose row exists, whatever its object state', () => {
    expect(ownedKeys([KEY], [live])).toEqual(new Set([KEY]));
    expect(ownedKeys([KEY], [gone])).toEqual(new Set([KEY]));
  });

  it('owns frames/ keys only while the attachment object is not deleted', () => {
    expect(ownedKeys([SHEET, MARKER], [live])).toEqual(new Set([SHEET, MARKER]));
    expect(ownedKeys([SHEET, MARKER], [gone])).toEqual(new Set());
  });

  it('owns nothing without a row', () => {
    expect(ownedKeys([KEY, SHEET], [])).toEqual(new Set());
  });
});

describe('limits', () => {
  it('caps a sheet at the inline image cap, 3 MiB', () => {
    expect(FRAME_SHEET_MAX_BYTES).toBe(3 * 1024 * 1024);
  });

  it('lets a claim go stale after a minute (longer than a make, within ctx.waitUntil)', () => {
    expect(FRAME_CLAIM_TTL_MS).toBe(60_000);
  });

  it('gives up after 3 attempts and retries a non-permanent failure after a day', () => {
    expect([FRAME_MAX_ATTEMPTS, FRAME_FAILURE_RETRY_MS]).toEqual([3, 24 * 60 * 60 * 1000]);
  });
});

describe('parseReason', () => {
  it.each([
    ['media', 'media'],
    ['oversize', 'oversize'],
    ['died', 'died'],
    [undefined, 'media'],
    ['junk', 'media'],
  ] as const)('%s → %s (an unknown reason is a retryable Media failure)', (raw, reason) => {
    expect(parseReason(raw)).toBe(reason);
  });
});

describe('markerBlocks', () => {
  const at = 1_000;
  it('keeps an oversize marker forever', () => {
    expect(markerBlocks({ reason: 'oversize', uploadedAt: at }, at + FRAME_FAILURE_RETRY_MS * 10)).toBe(true);
  });

  it.each(['media', 'died'] as const)('lets a %s marker expire after FRAME_FAILURE_RETRY_MS', (reason) => {
    expect(markerBlocks({ reason, uploadedAt: at }, at + FRAME_FAILURE_RETRY_MS - 1)).toBe(true);
    expect(markerBlocks({ reason, uploadedAt: at }, at + FRAME_FAILURE_RETRY_MS)).toBe(false);
  });
});

describe('fromStored', () => {
  it.each<[Parameters<typeof fromStored>[0], FrameSheet]>([
    [
      { sheet: true, marker: 'media', making: true },
      { kind: 'stored', save: 'done' },
    ],
    [
      { sheet: false, marker: 'oversize', making: true },
      { kind: 'failed', reason: 'oversize', save: 'done' },
    ],
    [
      { sheet: false, marker: undefined, making: true },
      { kind: 'making', holder: 'other' },
    ],
    [{ sheet: false, marker: undefined, making: false }, { kind: 'absent' }],
  ])('%j → %j', (found, state) => {
    expect(fromStored(found)).toEqual(state);
  });
});

describe('transition', () => {
  const absent: FrameSheet = { kind: 'absent' };
  const mine: FrameSheet = { kind: 'making', holder: 'self' };
  const theirs: FrameSheet = { kind: 'making', holder: 'other' };
  const storedPending: FrameSheet = { kind: 'stored', save: 'pending' };
  const storedSaved: FrameSheet = { kind: 'stored', save: 'saved' };
  const storedDone: FrameSheet = { kind: 'stored', save: 'done' };
  const failedPending = (reason: 'media' | 'oversize' | 'died'): FrameSheet => ({ kind: 'failed', reason, save: 'pending' });
  const failedSaved: FrameSheet = { kind: 'failed', reason: 'media', save: 'saved' };
  const failedDone: FrameSheet = { kind: 'failed', reason: 'media', save: 'done' };
  const claimed = (attempt: number): FrameSheetEvent => ({ kind: 'claimed', attempt });
  const claimLost: FrameSheetEvent = { kind: 'claimLost' };
  const made = (bytes: number): FrameSheetEvent => ({ kind: 'made', bytes });
  const mediaFailed: FrameSheetEvent = { kind: 'mediaFailed' };
  const gaveUp: FrameSheetEvent = { kind: 'abandoned' };
  const saved: FrameSheetEvent = { kind: 'saved' };
  const saveFailed: FrameSheetEvent = { kind: 'saveFailed' };
  const released: FrameSheetEvent = { kind: 'released' };

  it.each<[string, FrameSheet, FrameSheetEvent, FrameSheet]>([
    ['absent + claimed (first attempt) → making by this fetch', absent, claimed(1), mine],
    ['absent + claimed (the last allowed takeover) → making by this fetch', absent, claimed(FRAME_MAX_ATTEMPTS), mine],
    ['absent + claimed past the cap → failed (died), to save', absent, claimed(FRAME_MAX_ATTEMPTS + 1), failedPending('died')],
    ['absent + claimLost → making by another fetch', absent, claimLost, theirs],
    ['absent + made (ignored)', absent, made(1), absent],
    ['absent + mediaFailed (ignored)', absent, mediaFailed, absent],
    ['absent + abandoned (ignored)', absent, gaveUp, absent],
    ['absent + saved (ignored)', absent, saved, absent],
    ['making self + made within the cap → stored, to save', mine, made(FRAME_SHEET_MAX_BYTES), storedPending],
    ['making self + made over the cap → failed (oversize), to save', mine, made(FRAME_SHEET_MAX_BYTES + 1), failedPending('oversize')],
    ['making self + mediaFailed → failed (media), to save', mine, mediaFailed, failedPending('media')],
    ['making self + abandoned → absent (the claim stays for its TTL)', mine, gaveUp, absent],
    ['absent + saveFailed (ignored)', absent, saveFailed, absent],
    ['absent + released (ignored)', absent, released, absent],
    ['making self + saveFailed (ignored)', mine, saveFailed, mine],
    ['making self + released (ignored)', mine, released, mine],
    ['making self + claimed (ignored)', mine, claimed(1), mine],
    ['making self + claimLost (ignored)', mine, claimLost, mine],
    ['making self + saved (ignored)', mine, saved, mine],
    ["making other + made (ignored: not this fetch's make)", theirs, made(1), theirs],
    ['making other + mediaFailed (ignored)', theirs, mediaFailed, theirs],
    ['making other + abandoned (ignored)', theirs, gaveUp, theirs],
    ['stored pending + saved → saved, to release', storedPending, saved, storedSaved],
    ['stored pending + saveFailed → absent (the claim stays for its TTL)', storedPending, saveFailed, absent],
    ['stored pending + released (ignored)', storedPending, released, storedPending],
    ['stored saved + released → done', storedSaved, released, storedDone],
    ['stored saved + saved (ignored)', storedSaved, saved, storedSaved],
    ['stored saved + saveFailed (ignored)', storedSaved, saveFailed, storedSaved],
    ['stored done + saveFailed (ignored)', storedDone, saveFailed, storedDone],
    ['stored done + released (ignored)', storedDone, released, storedDone],
    ['stored pending + claimed (ignored)', storedPending, claimed(1), storedPending],
    ['stored done + saved (ignored)', storedDone, saved, storedDone],
    ['stored done + made (ignored)', storedDone, made(1), storedDone],
    ['failed pending + saved → saved, to release', failedPending('media'), saved, failedSaved],
    ['failed pending + saveFailed → absent (the claim stays for its TTL)', failedPending('died'), saveFailed, absent],
    ['failed saved + released → done', failedSaved, released, failedDone],
    ['failed pending + mediaFailed (ignored)', failedPending('died'), mediaFailed, failedPending('died')],
    ['failed done + claimed (ignored: the negative cache)', failedDone, claimed(1), failedDone],
    ['failed done + abandoned (ignored)', failedDone, gaveUp, failedDone],
  ])('%s', (_name, state, event, next) => {
    expect(transition(state, event)).toEqual(next);
  });
});

describe('fx', () => {
  it.each<[FrameSheet, readonly unknown[]]>([
    [{ kind: 'absent' }, []],
    [{ kind: 'making', holder: 'self' }, [{ kind: 'make' }]],
    [{ kind: 'making', holder: 'other' }, []],
    [{ kind: 'stored', save: 'pending' }, [{ kind: 'saveSheet' }]],
    [{ kind: 'stored', save: 'saved' }, [{ kind: 'release' }]],
    [{ kind: 'stored', save: 'done' }, []],
    [{ kind: 'failed', reason: 'died', save: 'pending' }, [{ kind: 'saveMarker', reason: 'died' }]],
    [{ kind: 'failed', reason: 'oversize', save: 'pending' }, [{ kind: 'saveMarker', reason: 'oversize' }]],
    [{ kind: 'failed', reason: 'oversize', save: 'saved' }, [{ kind: 'release' }]],
    [{ kind: 'failed', reason: 'media', save: 'done' }, []],
  ])('%j → %j', (state, effects) => {
    expect(fx(state)).toEqual(effects);
  });
});
