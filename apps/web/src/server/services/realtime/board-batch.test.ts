import type { Thread, ThreadID } from '@bot-2ch/domain/model';
import { describe, expect, it } from 'vitest';
import { THREAD_ID, thread } from '../../domain.fixture';
import { BOARD_BATCH_MS, MAX_TOMBSTONES, changedThreadID, compareThreadVersion, fx, mergeChange, restoreBoardBatch, transition } from './board-batch';
import type { BoardBatch, BoardBatchEvent, BoardBatchState, BoardChange } from './board-batch';

const OTHER_ID = '01JFZ8Y3X5K7M9N0P1Q2R3S4TB' as ThreadID;

const version = (postCount: number, id: ThreadID = THREAD_ID): Thread => ({ ...thread, id, postCount });
const upsert = (postCount: number, id: ThreadID = THREAD_ID): BoardChange => ({ kind: 'upsert', thread: version(postCount, id) });
const deleted = (id: ThreadID = THREAD_ID): BoardChange => ({ kind: 'deleted', threadID: id });

const idle = (pending: BoardBatch, alarm: 'unset' | 'set', gone: readonly ThreadID[] = []): BoardBatchState => ({ kind: 'idle', pending, alarm, deleted: gone });
const queued = (pending: BoardBatch, alarm: 'unset' | 'set', gone: readonly ThreadID[] = []): BoardBatchState => ({ kind: 'queued', pending, alarm, deleted: gone });
const flushing = (batch: BoardBatch): BoardBatchState => ({ kind: 'flushing', batch });
const notify = (change: BoardChange): BoardBatchEvent => ({ kind: 'notify', change });
const alarm: BoardBatchEvent = { kind: 'alarm' };
const boardDeleted: BoardBatchEvent = { kind: 'boardDeleted' };
const announcing: BoardBatchState = { kind: 'announcing' };

describe('changedThreadID', () => {
  it.each<{ change: BoardChange; expected: ThreadID }>([
    { change: upsert(2, OTHER_ID), expected: OTHER_ID },
    { change: deleted(OTHER_ID), expected: OTHER_ID },
  ])('$change.kind → its thread', ({ change, expected }) => {
    expect(changedThreadID(change)).toBe(expected);
  });
});

describe('mergeChange (keeps the newest change per thread)', () => {
  it.each<{ name: string; batch: BoardBatch; change: BoardChange; expected: BoardBatch }>([
    { name: 'adds a change for a new thread', batch: [], change: upsert(2), expected: [upsert(2)] },
    { name: 'keeps changes of other threads', batch: [upsert(2, OTHER_ID)], change: upsert(3), expected: [upsert(2, OTHER_ID), upsert(3)] },
    { name: 'a larger postCount replaces the row', batch: [upsert(2)], change: upsert(3), expected: [upsert(3)] },
    { name: 'a smaller postCount is dropped', batch: [upsert(3)], change: upsert(2), expected: [upsert(3)] },
    { name: 'a deletion replaces an upsert', batch: [upsert(3), upsert(1, OTHER_ID)], change: deleted(), expected: [deleted(), upsert(1, OTHER_ID)] },
    { name: 'an upsert never revives a deletion', batch: [deleted()], change: upsert(9), expected: [deleted()] },
    { name: 'a deletion of another thread is added', batch: [upsert(3)], change: deleted(OTHER_ID), expected: [upsert(3), deleted(OTHER_ID)] },
  ])('$name', ({ batch, change, expected }) => {
    expect(mergeChange(batch, change)).toEqual(expected);
  });

  it.each<{ name: string; batch: BoardBatch; change: BoardChange }>([
    { name: 'the same upsert', batch: [upsert(3)], change: upsert(3) },
    { name: 'an older upsert', batch: [upsert(3)], change: upsert(2) },
    { name: 'the same deletion', batch: [deleted()], change: deleted() },
    { name: 'an upsert after a deletion', batch: [deleted()], change: upsert(4) },
  ])('returns the same batch for $name (no change to store)', ({ batch, change }) => {
    expect(mergeChange(batch, change)).toBe(batch);
  });
});

describe('restoreBoardBatch (rebuilt from ctx.storage and the runtime alarm)', () => {
  it('starts idle with the stored batch and alarm', () => {
    expect(restoreBoardBatch([upsert(2)], 'set', [OTHER_ID])).toEqual(idle([upsert(2)], 'set', [OTHER_ID]));
  });

  it('starts empty when nothing is stored', () => {
    expect(restoreBoardBatch(undefined, 'unset', undefined)).toEqual(idle([], 'unset'));
  });
});

describe('transition', () => {
  it.each<{ name: string; state: BoardBatchState; event: BoardBatchEvent; expected: BoardBatchState }>([
    { name: 'the first change queues and keeps the alarm unset', state: idle([], 'unset'), event: notify(upsert(2)), expected: queued([upsert(2)], 'unset') },
    { name: 'a change while the alarm is set queues it', state: idle([upsert(2)], 'set'), event: notify(upsert(2, OTHER_ID)), expected: queued([upsert(2), upsert(2, OTHER_ID)], 'set') },
    { name: 'a duplicate without an alarm re-arms it', state: idle([upsert(2)], 'unset'), event: notify(upsert(2)), expected: queued([upsert(2)], 'unset') },
    { name: 'the alarm flushes a pending batch', state: idle([upsert(2), deleted(OTHER_ID)], 'unset'), event: alarm, expected: flushing([upsert(2), deleted(OTHER_ID)]) },
    { name: 'queued ignores notify', state: queued([upsert(2)], 'set'), event: notify(upsert(3)), expected: queued([upsert(2)], 'set') },
    { name: 'queued ignores alarm', state: queued([upsert(2)], 'set'), event: alarm, expected: queued([upsert(2)], 'set') },
    { name: 'flushing ignores notify', state: flushing([upsert(2)]), event: notify(upsert(3)), expected: flushing([upsert(2)]) },
    { name: 'flushing ignores alarm', state: flushing([upsert(2)]), event: alarm, expected: flushing([upsert(2)]) },
    { name: 'a deletion queues and records a tombstone', state: idle([upsert(2)], 'set'), event: notify(deleted()), expected: queued([deleted()], 'set', [THREAD_ID]) },
    { name: 'boardDeleted announces at once, leaving the pending batch and its alarm alone', state: idle([upsert(2)], 'set', [OTHER_ID]), event: boardDeleted, expected: announcing },
    { name: 'boardDeleted with nothing pending still announces', state: idle([], 'unset'), event: boardDeleted, expected: announcing },
    { name: 'queued ignores boardDeleted', state: queued([upsert(2)], 'set'), event: boardDeleted, expected: queued([upsert(2)], 'set') },
    { name: 'flushing ignores boardDeleted', state: flushing([upsert(2)]), event: boardDeleted, expected: flushing([upsert(2)]) },
    { name: 'a deletion of a thread already in the batch replaces it', state: idle([], 'unset', [OTHER_ID]), event: notify(deleted()), expected: queued([deleted()], 'unset', [OTHER_ID, THREAD_ID]) },
  ])('$name', ({ state, event, expected }) => {
    expect(transition(state, event)).toEqual(expected);
  });

  it.each<{ name: string; state: BoardBatchState; event: BoardBatchEvent }>([
    { name: 'a duplicate notify while the alarm is set', state: idle([upsert(2)], 'set'), event: notify(upsert(2)) },
    { name: 'an older notify while the alarm is set', state: idle([upsert(3)], 'set'), event: notify(upsert(2)) },
    { name: 'an alarm with nothing pending', state: idle([], 'unset'), event: alarm },
    { name: 'queued, any event', state: queued([upsert(2)], 'set'), event: alarm },
    { name: 'flushing, any event', state: flushing([upsert(2)]), event: notify(upsert(9)) },
    { name: 'a late upsert of a deleted thread, after the flush', state: idle([], 'unset', [THREAD_ID]), event: notify(upsert(9)) },
    { name: 'the deletion again, after the flush', state: idle([], 'unset', [THREAD_ID]), event: notify(deleted()) },
    { name: 'announcing, a notify', state: announcing, event: notify(upsert(2)) },
    { name: 'announcing, an alarm', state: announcing, event: alarm },
    { name: 'announcing, boardDeleted again', state: announcing, event: boardDeleted },
  ])('returns the same state for $name (the driver runs no effects)', ({ state, event }) => {
    expect(transition(state, event)).toBe(state);
  });

  it('announces a retried boardDeleted again: the pages only pull the board once more (retryable)', () => {
    const rebuilt = restoreBoardBatch(undefined, 'unset', undefined);

    expect(fx(transition(rebuilt, boardDeleted))).toEqual(fx(transition(transition(rebuilt, boardDeleted), boardDeleted)));
  });

  it('is idempotent: the same notify on the state rebuilt after it changes nothing (retryable)', () => {
    const first = transition(idle([], 'unset'), notify(upsert(2)));
    const stored = first.kind === 'queued' ? first.pending : [];
    const rebuilt = restoreBoardBatch(stored, 'set', []);

    expect(transition(rebuilt, notify(upsert(2)))).toBe(rebuilt);
    expect(fx(rebuilt)).toEqual([]);
  });
});

describe('tombstones (specs/room.qnt deletedStaysDeleted)', () => {
  it('keeps only the newest MAX_TOMBSTONES deletions', () => {
    const many = Array.from({ length: MAX_TOMBSTONES }, (_, i) => `01JFZ8Y3X5K7M9N0P1Q${String(i).padStart(7, '0')}` as ThreadID);
    const next = transition(idle([], 'set', many), notify(deleted()));
    expect(next.kind === 'queued' ? next.deleted : []).toEqual([...many.slice(1), THREAD_ID]);
  });

  it('an upsert of another thread keeps the tombstones as they are', () => {
    const next = transition(idle([], 'set', [OTHER_ID]), notify(upsert(2)));
    expect(next).toEqual(queued([upsert(2)], 'set', [OTHER_ID]));
  });
});

describe('compareThreadVersion (the one version order of the batch and the client cache)', () => {
  const at = (postCount: number, lastPostedAt: number, state: Thread['state'] = { kind: 'open' }): Thread => ({ ...thread, postCount, lastPostedAt, state });

  it.each<{ name: string; a: Thread; b: Thread; sign: number }>([
    { name: 'more posts is newer', a: at(3, 1), b: at(2, 9), sign: 1 },
    { name: 'fewer posts is older', a: at(2, 9), b: at(3, 1), sign: -1 },
    { name: 'same count, later post is newer', a: at(2, 5), b: at(2, 4), sign: 1 },
    { name: 'same count, earlier post is older', a: at(2, 4), b: at(2, 5), sign: -1 },
    { name: 'same post, full is newer than open', a: at(2, 4, { kind: 'full' }), b: at(2, 4), sign: 1 },
    { name: 'same post, archived is newer than full', a: at(2, 4, { kind: 'archived' }), b: at(2, 4, { kind: 'full' }), sign: 1 },
    { name: 'same post, deleted is newer than archived', a: at(2, 4, { kind: 'deleted', deletedAt: 1 }), b: at(2, 4, { kind: 'archived' }), sign: 1 },
    { name: 'same post, open is older than full', a: at(2, 4), b: at(2, 4, { kind: 'full' }), sign: -1 },
    { name: 'the same version', a: at(2, 4), b: at(2, 4), sign: 0 },
  ])('$name', ({ a, b, sign }) => {
    expect(Math.sign(compareThreadVersion(a, b))).toBe(sign);
  });

  it('lets a state change with the same post count replace the batched row', () => {
    const archived: BoardChange = { kind: 'upsert', thread: { ...version(3), state: { kind: 'archived' } } };
    expect(mergeChange([upsert(3)], archived)).toEqual([archived]);
  });
});

describe('fx', () => {
  it.each<{ name: string; state: BoardBatchState; expected: ReturnType<typeof fx> }>([
    { name: 'idle does nothing', state: idle([upsert(2)], 'set'), expected: [] },
    {
      name: 'queued without an alarm stores and sets the alarm',
      state: queued([upsert(2)], 'unset', [OTHER_ID]),
      expected: [
        { kind: 'storePending', pending: [upsert(2)] },
        { kind: 'storeDeleted', deleted: [OTHER_ID] },
        { kind: 'setAlarm', delayMs: BOARD_BATCH_MS },
      ],
    },
    {
      name: 'queued with an alarm only stores',
      state: queued([upsert(2)], 'set'),
      expected: [
        { kind: 'storePending', pending: [upsert(2)] },
        { kind: 'storeDeleted', deleted: [] },
      ],
    },
    {
      name: 'flushing clears the batch, then broadcasts it',
      state: flushing([upsert(2)]),
      expected: [{ kind: 'clearPending' }, { kind: 'broadcast', batch: [upsert(2)] }],
    },
    { name: 'announcing broadcasts boardDeleted and stores nothing', state: announcing, expected: [{ kind: 'broadcastBoardDeleted' }] },
  ])('$name', ({ state, expected }) => {
    expect(fx(state)).toEqual(expected);
  });

  it('batches about once a second (design spec 2.3)', () => {
    expect(BOARD_BATCH_MS).toBe(1000);
  });
});
