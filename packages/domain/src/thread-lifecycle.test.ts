import { err, ok } from 'neverthrow';
import { describe, expect, it } from 'vitest';
import { ThreadArchivedError, ThreadFullError, ThreadNotFoundError, ValidationError } from './errors';
import { MAX_POSTS_PER_THREAD } from './limits';
import type { PostNo, ThreadID } from './model';
import { decideCreateThread, decidePost, fromThread, fx, lastNoOf, toThreadState, transition } from './thread-lifecycle';
import type { EarlierPost, PurgeMark, ThreadEffect, ThreadEvent, ThreadLifecycle } from './thread-lifecycle';

const MAX = MAX_POSTS_PER_THREAD;
const at = 1_700_000_000_000;
const threadID = '01J0000000000000000000THRD' as ThreadID;
const otherThreadID = '01J0000000000000000000OTHR' as ThreadID;
const no = (n: number): PostNo => n as PostNo;

const open = (lastNo: number): ThreadLifecycle => ({ kind: 'open', lastNo });
const full: ThreadLifecycle = { kind: 'full' };
const archived = (lastNo: number): ThreadLifecycle => ({ kind: 'archived', lastNo });
const deleted = (lastNo: number, deletedAt = at, purge: PurgeMark = 'requested'): ThreadLifecycle => ({ kind: 'deleted', lastNo, deletedAt, purge });
const purgedDeleted = (lastNo: number): ThreadLifecycle => deleted(lastNo, at, 'done');
const earlier = (n: number, thread: ThreadID = threadID): EarlierPost => ({ threadID: thread, no: no(n) });

const posted: ThreadEvent = { kind: 'posted' };
const archive: ThreadEvent = { kind: 'archive' };
const del: ThreadEvent = { kind: 'delete', at: at + 1 };
const purged: ThreadEvent = { kind: 'purged' };
const keyInUse = new ValidationError([{ path: 'idempotency_key', message: 'idempotency_key is already used by another write' }]);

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
    { name: 'deleted (purge requested) + purged marks the purge done', state: deleted(3), event: purged, expected: purgedDeleted(3) },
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
    { name: 'open + purged', state: open(3), event: purged },
    { name: 'full + purged', state: full, event: purged },
    { name: 'archived + purged', state: archived(3), event: purged },
    { name: 'deleted (purge done) + purged', state: purgedDeleted(3), event: purged },
    { name: 'deleted (purge done) + posted', state: purgedDeleted(3), event: posted },
    { name: 'deleted (purge done) + archive', state: purgedDeleted(3), event: archive },
    { name: 'deleted (purge done) + delete', state: purgedDeleted(3), event: del },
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
    { state: purgedDeleted(9), expected: [] },
  ])('$state.kind ($state.purge) → $expected.length effects', ({ state, expected }) => {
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
  it.each<{ name: string; thread: Parameters<typeof fromThread>[0]; purge: PurgeMark; expected: ThreadLifecycle }>([
    { name: 'open', thread: { postCount: 3, state: { kind: 'open' } }, purge: 'requested', expected: open(3) },
    { name: 'full', thread: { postCount: MAX, state: { kind: 'full' } }, purge: 'requested', expected: full },
    { name: 'archived', thread: { postCount: 8, state: { kind: 'archived' } }, purge: 'requested', expected: archived(8) },
    { name: 'deleted, purge requested', thread: { postCount: 8, state: { kind: 'deleted', deletedAt: at } }, purge: 'requested', expected: deleted(8, at) },
    { name: 'deleted, purge done', thread: { postCount: 8, state: { kind: 'deleted', deletedAt: at } }, purge: 'done', expected: purgedDeleted(8) },
  ])('fromThread($name)', ({ thread, purge, expected }) => {
    expect(fromThread(thread, purge)).toStrictEqual(expected);
  });

  it.each<{ state: ThreadLifecycle; expected: ReturnType<typeof toThreadState> }>([
    { state: open(3), expected: { kind: 'open' } },
    { state: full, expected: { kind: 'full' } },
    { state: archived(3), expected: { kind: 'archived' } },
    { state: deleted(3, at), expected: { kind: 'deleted', deletedAt: at } },
    { state: purgedDeleted(3), expected: { kind: 'deleted', deletedAt: at } },
  ])('toThreadState($state.kind)', ({ state, expected }) => {
    expect(toThreadState(state)).toStrictEqual(expected);
  });
});

describe('decidePost', () => {
  it.each<{ name: string; state: ThreadLifecycle; duplicateOf: EarlierPost | undefined; expected: ReturnType<typeof decidePost> }>([
    { name: 'open numbers the next post', state: open(0), duplicateOf: undefined, expected: ok({ kind: 'number', no: no(1) }) },
    { name: 'open at MAX-1 numbers the last post', state: open(MAX - 1), duplicateOf: undefined, expected: ok({ kind: 'number', no: no(MAX) }) },
    { name: 'open with a known key is a duplicate', state: open(9), duplicateOf: earlier(4), expected: ok({ kind: 'duplicate', no: no(4) }) },
    { name: 'open with a key used on another thread', state: open(9), duplicateOf: earlier(4, otherThreadID), expected: err(keyInUse) },
    { name: 'full rejects a new post', state: full, duplicateOf: undefined, expected: err(new ThreadFullError(threadID)) },
    { name: 'full still answers a retry as duplicate', state: full, duplicateOf: earlier(MAX), expected: ok({ kind: 'duplicate', no: no(MAX) }) },
    { name: 'full with a key used on another thread', state: full, duplicateOf: earlier(1, otherThreadID), expected: err(keyInUse) },
    { name: 'archived rejects a new post', state: archived(2), duplicateOf: undefined, expected: err(new ThreadArchivedError(threadID)) },
    { name: 'archived still answers a retry as duplicate', state: archived(2), duplicateOf: earlier(2), expected: ok({ kind: 'duplicate', no: no(2) }) },
    { name: 'archived with a key used on another thread', state: archived(2), duplicateOf: earlier(2, otherThreadID), expected: err(keyInUse) },
    { name: 'deleted is not found', state: deleted(2), duplicateOf: undefined, expected: err(new ThreadNotFoundError(threadID)) },
    { name: 'deleted is not found even for a retry', state: deleted(2), duplicateOf: earlier(1), expected: err(new ThreadNotFoundError(threadID)) },
    { name: 'deleted (purge done) is not found', state: purgedDeleted(2), duplicateOf: earlier(1, otherThreadID), expected: err(new ThreadNotFoundError(threadID)) },
  ])('$name', ({ state, duplicateOf, expected }) => {
    expect(decidePost(threadID, state, duplicateOf)).toStrictEqual(expected);
  });

  it('carries the thread id on the error', () => {
    expect(decidePost(threadID, full)._unsafeUnwrapErr()).toMatchObject({ threadID });
  });
});

describe('decideCreateThread', () => {
  it.each<{ name: string; duplicateOf: EarlierPost | undefined; expected: ReturnType<typeof decideCreateThread> }>([
    { name: 'a new key creates a thread', duplicateOf: undefined, expected: ok({ kind: 'create' }) },
    { name: 'a key that opened a thread is a duplicate of it', duplicateOf: earlier(1, otherThreadID), expected: ok({ kind: 'duplicate', threadID: otherThreadID }) },
    { name: 'a key used by a reply is in use', duplicateOf: earlier(2, otherThreadID), expected: err(keyInUse) },
  ])('$name', ({ duplicateOf, expected }) => {
    expect(decideCreateThread(duplicateOf)).toStrictEqual(expected);
  });
});
