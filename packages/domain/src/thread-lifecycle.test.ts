import { err, ok } from 'neverthrow';
import { describe, expect, it } from 'vitest';
import { ThreadArchivedError, ThreadFullError, ThreadNotFoundError } from './errors';
import { MAX_POSTS_PER_THREAD } from './limits';
import type { PostNo, ThreadID, ThreadState } from './model';
import { decidePost, fromThread, fx, lastNoOf, toThreadState, transition } from './thread-lifecycle';
import type { ThreadEffect, ThreadEvent, ThreadLifecycle } from './thread-lifecycle';

const MAX = MAX_POSTS_PER_THREAD;
const at = 1_700_000_000_000;
const threadID = '01J0000000000000000000THRD' as ThreadID;
const no = (n: number): PostNo => n as PostNo;

const open = (lastNo: number): ThreadLifecycle => ({ kind: 'open', lastNo });
const full: ThreadLifecycle = { kind: 'full' };
const archived = (lastNo: number): ThreadLifecycle => ({ kind: 'archived', lastNo });
const deleted = (lastNo: number, deletedAt = at): ThreadLifecycle => ({ kind: 'deleted', lastNo, deletedAt });

const posted: ThreadEvent = { kind: 'posted' };
const archive: ThreadEvent = { kind: 'archive' };
const del: ThreadEvent = { kind: 'delete', at: at + 1 };

describe('transition', () => {
  it.each<{ name: string; state: ThreadLifecycle; event: ThreadEvent; expected: ThreadLifecycle }>([
    { name: 'open(0) + posted numbers the first post', state: open(0), event: posted, expected: open(1) },
    { name: 'open(5) + posted', state: open(5), event: posted, expected: open(6) },
    { name: 'open(MAX-2) + posted stays open', state: open(MAX - 2), event: posted, expected: open(MAX - 1) },
    { name: 'open(MAX-1) + posted fills the thread', state: open(MAX - 1), event: posted, expected: full },
    { name: 'open + archive', state: open(7), event: archive, expected: archived(7) },
    { name: 'open + delete', state: open(7), event: del, expected: deleted(7, at + 1) },
    { name: 'full + archive keeps the cap as lastNo', state: full, event: archive, expected: archived(MAX) },
    { name: 'full + delete keeps the cap as lastNo', state: full, event: del, expected: deleted(MAX, at + 1) },
    { name: 'archived + delete', state: archived(3), event: del, expected: deleted(3, at + 1) },
  ])('$name', ({ state, event, expected }) => {
    expect(transition(state, event)).toEqual(expected);
  });

  it.each<{ name: string; state: ThreadLifecycle; event: ThreadEvent }>([
    { name: 'full + posted', state: full, event: posted },
    { name: 'archived + posted', state: archived(3), event: posted },
    { name: 'archived + archive', state: archived(3), event: archive },
    { name: 'deleted + posted', state: deleted(3), event: posted },
    { name: 'deleted + archive', state: deleted(3), event: archive },
    { name: 'deleted + delete keeps the first deletedAt', state: deleted(3), event: del },
  ])('$name returns the same state', ({ state, event }) => {
    expect(transition(state, event)).toBe(state);
  });
});

describe('fx', () => {
  it.each<{ state: ThreadLifecycle; expected: readonly ThreadEffect[] }>([
    { state: open(1), expected: [{ kind: 'notifyPosted', lastNo: 1 }] },
    { state: open(42), expected: [{ kind: 'notifyPosted', lastNo: 42 }] },
    { state: full, expected: [{ kind: 'notifyPosted', lastNo: MAX }] },
    { state: archived(9), expected: [] },
    { state: deleted(9), expected: [{ kind: 'notifyDeleted' }, { kind: 'purgeAttachments' }] },
  ])('$state.kind → $expected.length effects', ({ state, expected }) => {
    expect(fx(state)).toEqual(expected);
  });
});

describe('lastNoOf', () => {
  it.each<{ state: ThreadLifecycle; expected: number }>([
    { state: open(4), expected: 4 },
    { state: full, expected: MAX },
    { state: archived(5), expected: 5 },
    { state: deleted(6), expected: 6 },
  ])('$state.kind → $expected', ({ state, expected }) => {
    expect(lastNoOf(state)).toBe(expected);
  });
});

describe('fromThread / toThreadState', () => {
  it.each<{ name: string; thread: Parameters<typeof fromThread>[0]; expected: ThreadLifecycle }>([
    { name: 'open', thread: { postCount: 3, state: { kind: 'open' } }, expected: open(3) },
    { name: 'full', thread: { postCount: MAX, state: { kind: 'full' } }, expected: full },
    { name: 'archived', thread: { postCount: 8, state: { kind: 'archived' } }, expected: archived(8) },
    { name: 'deleted', thread: { postCount: 8, state: { kind: 'deleted', deletedAt: at } }, expected: deleted(8, at) },
  ])('fromThread($name)', ({ thread, expected }) => {
    expect(fromThread(thread)).toEqual(expected);
  });

  it.each<{ state: ThreadLifecycle; expected: ReturnType<typeof toThreadState> }>([
    { state: open(3), expected: { kind: 'open' } },
    { state: full, expected: { kind: 'full' } },
    { state: archived(3), expected: { kind: 'archived' } },
    { state: deleted(3, at), expected: { kind: 'deleted', deletedAt: at } },
  ])('toThreadState($state.kind)', ({ state, expected }) => {
    expect(toThreadState(state)).toEqual(expected);
  });
});

describe('decidePost', () => {
  it.each<{ name: string; state: ThreadLifecycle; duplicateOf: PostNo | undefined; expected: ReturnType<typeof decidePost> }>([
    { name: 'open numbers the next post', state: open(0), duplicateOf: undefined, expected: ok({ kind: 'number', no: no(1) }) },
    { name: 'open at MAX-1 numbers the last post', state: open(MAX - 1), duplicateOf: undefined, expected: ok({ kind: 'number', no: no(MAX) }) },
    { name: 'open with a known key is a duplicate', state: open(9), duplicateOf: no(4), expected: ok({ kind: 'duplicate', no: no(4) }) },
    { name: 'full rejects a new post', state: full, duplicateOf: undefined, expected: err(new ThreadFullError(threadID)) },
    { name: 'full still answers a retry as duplicate', state: full, duplicateOf: no(MAX), expected: ok({ kind: 'duplicate', no: no(MAX) }) },
    { name: 'archived rejects a new post', state: archived(2), duplicateOf: undefined, expected: err(new ThreadArchivedError(threadID)) },
    { name: 'archived still answers a retry as duplicate', state: archived(2), duplicateOf: no(2), expected: ok({ kind: 'duplicate', no: no(2) }) },
    { name: 'deleted is not found', state: deleted(2), duplicateOf: undefined, expected: err(new ThreadNotFoundError(threadID)) },
    { name: 'deleted is not found even for a retry', state: deleted(2), duplicateOf: no(1), expected: err(new ThreadNotFoundError(threadID)) },
  ])('$name', ({ state, duplicateOf, expected }) => {
    expect(decidePost(threadID, state, duplicateOf)).toEqual(expected);
  });

  it('carries the thread id on the error', () => {
    expect(decidePost(threadID, full)._unsafeUnwrapErr()).toMatchObject({ threadID });
  });
});

// Rows and events can carry an unknown kind at runtime (a newer D1 row, a bad cast); every switch passes it through.
describe('unknown kinds pass through unchanged', () => {
  const bogusState = { kind: 'bogus' } as unknown as ThreadLifecycle;
  const bogusEvent = { kind: 'bogus' } as unknown as ThreadEvent;

  it.each<{ name: string; state: ThreadLifecycle }>([
    { name: 'open', state: open(1) },
    { name: 'full', state: full },
    { name: 'archived', state: archived(1) },
    { name: 'deleted', state: deleted(1) },
  ])('transition($name, unknown event)', ({ state }) => {
    expect(transition(state, bogusEvent)).toBe(bogusEvent);
  });

  it('transition(unknown state)', () => {
    expect(transition(bogusState, posted)).toBe(bogusState);
  });

  it('fx(unknown state)', () => {
    expect(fx(bogusState)).toBe(bogusState);
  });

  it('lastNoOf(unknown state)', () => {
    expect(lastNoOf(bogusState)).toBe(bogusState);
  });

  it('fromThread(unknown row state)', () => {
    const state = { kind: 'bogus' } as unknown as ThreadState;
    expect(fromThread({ postCount: 1, state })).toBe(state);
  });

  it('toThreadState(unknown state)', () => {
    expect(toThreadState(bogusState)).toBe(bogusState);
  });

  it('decidePost(unknown state)', () => {
    expect(decidePost(threadID, bogusState)).toBe(bogusState);
  });
});
