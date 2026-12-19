import { describe, expect, it } from 'vitest';
import { FRAME_SHEET_MAX_BYTES, frameKeys, fromStored, fx, ownedKeys, parentOf, transition } from './frame-sheet';
import type { FrameSheet, FrameSheetEvent } from './frame-sheet';

const ID = '01MA6Q9GQJRJ4KDGB39JM0CJBN';
const KEY = `files/${ID}`;
const SHEET = `files/${ID}/frames/0.jpg`;
const MARKER = `files/${ID}/frames/none`;

describe('frameKeys', () => {
  it('puts the sheet and the failure marker under the attachment key', () => {
    expect(frameKeys(KEY)).toEqual({ sheet: SHEET, marker: MARKER });
  });
});

describe('parentOf', () => {
  it.each([SHEET, MARKER])('maps %s to its attachment key', (key) => {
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

describe('FRAME_SHEET_MAX_BYTES', () => {
  it('is the inline image cap, 3 MiB', () => {
    expect(FRAME_SHEET_MAX_BYTES).toBe(3 * 1024 * 1024);
  });
});

describe('fromStored', () => {
  it('rebuilds the state from what R2 holds', () => {
    expect(fromStored({ sheet: true, marker: false })).toEqual({ kind: 'stored', save: 'done' });
    expect(fromStored({ sheet: true, marker: true })).toEqual({ kind: 'stored', save: 'done' });
    expect(fromStored({ sheet: false, marker: true })).toEqual({ kind: 'failed', save: 'done' });
    expect(fromStored({ sheet: false, marker: false })).toEqual({ kind: 'absent' });
  });
});

describe('transition', () => {
  const absent: FrameSheet = { kind: 'absent' };
  const making: FrameSheet = { kind: 'making' };
  const storedPending: FrameSheet = { kind: 'stored', save: 'pending' };
  const storedDone: FrameSheet = { kind: 'stored', save: 'done' };
  const failedPending: FrameSheet = { kind: 'failed', save: 'pending' };
  const failedDone: FrameSheet = { kind: 'failed', save: 'done' };
  const requested: FrameSheetEvent = { kind: 'requested' };
  const made = (bytes: number): FrameSheetEvent => ({ kind: 'made', bytes });
  const mediaFailed: FrameSheetEvent = { kind: 'mediaFailed' };
  const abandoned: FrameSheetEvent = { kind: 'abandoned' };
  const saved: FrameSheetEvent = { kind: 'saved' };

  it.each<[string, FrameSheet, FrameSheetEvent, FrameSheet]>([
    ['absent + requested → making', absent, requested, making],
    ['absent + made (ignored)', absent, made(1), absent],
    ['absent + mediaFailed (ignored)', absent, mediaFailed, absent],
    ['absent + abandoned (ignored)', absent, abandoned, absent],
    ['absent + saved (ignored)', absent, saved, absent],
    ['making + made within the cap → stored, to save', making, made(FRAME_SHEET_MAX_BYTES), storedPending],
    ['making + made over the cap → failed, to save', making, made(FRAME_SHEET_MAX_BYTES + 1), failedPending],
    ['making + mediaFailed → failed, to save', making, mediaFailed, failedPending],
    ['making + abandoned → absent (the next fetch tries again)', making, abandoned, absent],
    ['making + requested (ignored)', making, requested, making],
    ['making + saved (ignored)', making, saved, making],
    ['stored pending + saved → done', storedPending, saved, storedDone],
    ['stored pending + requested (ignored)', storedPending, requested, storedPending],
    ['stored done + anything (ignored)', storedDone, requested, storedDone],
    ['stored done + made (ignored)', storedDone, made(1), storedDone],
    ['failed pending + saved → done', failedPending, saved, failedDone],
    ['failed pending + mediaFailed (ignored)', failedPending, mediaFailed, failedPending],
    ['failed done + requested (ignored: the negative cache)', failedDone, requested, failedDone],
    ['failed done + abandoned (ignored)', failedDone, abandoned, failedDone],
  ])('%s', (_name, state, event, next) => {
    expect(transition(state, event)).toEqual(next);
  });
});

describe('fx', () => {
  it.each<[FrameSheet, readonly unknown[]]>([
    [{ kind: 'absent' }, []],
    [{ kind: 'making' }, [{ kind: 'make' }]],
    [{ kind: 'stored', save: 'pending' }, [{ kind: 'saveSheet' }]],
    [{ kind: 'stored', save: 'done' }, []],
    [{ kind: 'failed', save: 'pending' }, [{ kind: 'saveMarker' }]],
    [{ kind: 'failed', save: 'done' }, []],
  ])('%j → %j', (state, effects) => {
    expect(fx(state)).toEqual(effects);
  });
});
