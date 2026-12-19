import { describe, expect, it } from 'vitest';
import { FRAME_CLAIM_TTL_MS, FRAME_SHEET_MAX_BYTES, frameKeys, fromStored, fx, ownedKeys, parentOf, transition } from './frame-sheet';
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
});

describe('fromStored', () => {
  it.each<[{ sheet: boolean; marker: boolean; making: boolean }, FrameSheet]>([
    [
      { sheet: true, marker: true, making: true },
      { kind: 'stored', save: 'done' },
    ],
    [
      { sheet: false, marker: true, making: true },
      { kind: 'failed', save: 'done' },
    ],
    [
      { sheet: false, marker: false, making: true },
      { kind: 'making', holder: 'other' },
    ],
    [{ sheet: false, marker: false, making: false }, { kind: 'absent' }],
  ])('%j → %j', (found, state) => {
    expect(fromStored(found)).toEqual(state);
  });
});

describe('transition', () => {
  const absent: FrameSheet = { kind: 'absent' };
  const mine: FrameSheet = { kind: 'making', holder: 'self' };
  const theirs: FrameSheet = { kind: 'making', holder: 'other' };
  const abandoned: FrameSheet = { kind: 'abandoned' };
  const storedPending: FrameSheet = { kind: 'stored', save: 'pending' };
  const storedDone: FrameSheet = { kind: 'stored', save: 'done' };
  const failedPending: FrameSheet = { kind: 'failed', save: 'pending' };
  const failedDone: FrameSheet = { kind: 'failed', save: 'done' };
  const claimed: FrameSheetEvent = { kind: 'claimed' };
  const claimLost: FrameSheetEvent = { kind: 'claimLost' };
  const made = (bytes: number): FrameSheetEvent => ({ kind: 'made', bytes });
  const mediaFailed: FrameSheetEvent = { kind: 'mediaFailed' };
  const gaveUp: FrameSheetEvent = { kind: 'abandoned' };
  const saved: FrameSheetEvent = { kind: 'saved' };

  it.each<[string, FrameSheet, FrameSheetEvent, FrameSheet]>([
    ['absent + claimed → making by this fetch', absent, claimed, mine],
    ['absent + claimLost → making by another fetch', absent, claimLost, theirs],
    ['absent + made (ignored)', absent, made(1), absent],
    ['absent + mediaFailed (ignored)', absent, mediaFailed, absent],
    ['absent + abandoned (ignored)', absent, gaveUp, absent],
    ['absent + saved (ignored)', absent, saved, absent],
    ['making self + made within the cap → stored, to save', mine, made(FRAME_SHEET_MAX_BYTES), storedPending],
    ['making self + made over the cap → failed, to save', mine, made(FRAME_SHEET_MAX_BYTES + 1), failedPending],
    ['making self + mediaFailed → failed, to save', mine, mediaFailed, failedPending],
    ['making self + abandoned → abandoned (release the claim)', mine, gaveUp, abandoned],
    ['making self + claimed (ignored)', mine, claimed, mine],
    ['making self + claimLost (ignored)', mine, claimLost, mine],
    ['making self + saved (ignored)', mine, saved, mine],
    ["making other + made (ignored: not this fetch's make)", theirs, made(1), theirs],
    ['making other + mediaFailed (ignored)', theirs, mediaFailed, theirs],
    ['making other + abandoned (ignored)', theirs, gaveUp, theirs],
    ['abandoned + saved → absent (the next fetch claims again)', abandoned, saved, absent],
    ['abandoned + claimed (ignored)', abandoned, claimed, abandoned],
    ['stored pending + saved → done', storedPending, saved, storedDone],
    ['stored pending + claimed (ignored)', storedPending, claimed, storedPending],
    ['stored done + saved (ignored)', storedDone, saved, storedDone],
    ['stored done + made (ignored)', storedDone, made(1), storedDone],
    ['failed pending + saved → done', failedPending, saved, failedDone],
    ['failed pending + mediaFailed (ignored)', failedPending, mediaFailed, failedPending],
    ['failed done + claimed (ignored: the negative cache)', failedDone, claimed, failedDone],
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
    [{ kind: 'abandoned' }, [{ kind: 'release' }]],
    [{ kind: 'stored', save: 'pending' }, [{ kind: 'saveSheet' }, { kind: 'release' }]],
    [{ kind: 'stored', save: 'done' }, []],
    [{ kind: 'failed', save: 'pending' }, [{ kind: 'saveMarker' }, { kind: 'release' }]],
    [{ kind: 'failed', save: 'done' }, []],
  ])('%j → %j', (state, effects) => {
    expect(fx(state)).toEqual(effects);
  });
});
