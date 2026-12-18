import type { Thread, ThreadID, ThreadState } from '@bot-2ch/domain/model';

// Board room batching (design spec §2.3; specs/room.qnt module boardBatch). The DO hibernates, so each notify
// and alarm rebuilds the state from ctx.storage (pending) and the runtime alarm, runs one transition, runs fx
// once when the state changed (a new reference), and drops the state.

/** BOARD_BATCH_MS after the first change, the alarm sends every pending change at once. */
export const BOARD_BATCH_MS = 1000;

/** Deleted threads the room remembers, so a late retried upsert never brings one back (oldest dropped first). */
export const MAX_TOMBSTONES = 500;

export type BoardChange = { readonly kind: 'upsert'; readonly thread: Thread } | { readonly kind: 'deleted'; readonly threadID: ThreadID };

/** At most one change per thread. */
export type BoardBatch = readonly BoardChange[];

export type AlarmMark = 'unset' | 'set';

export type BoardBatchState =
  | { readonly kind: 'idle'; readonly pending: BoardBatch; readonly alarm: AlarmMark; readonly deleted: readonly ThreadID[] }
  | { readonly kind: 'queued'; readonly pending: BoardBatch; readonly alarm: AlarmMark; readonly deleted: readonly ThreadID[] }
  | { readonly kind: 'flushing'; readonly batch: BoardBatch }
  /** The board itself was deleted: told at once, neither batched nor stored (the pages pull the board). */
  | { readonly kind: 'announcing' };

export type BoardBatchEvent = { readonly kind: 'notify'; readonly change: BoardChange } | { readonly kind: 'alarm' } | { readonly kind: 'boardDeleted' };

export type BoardBatchEffect =
  | { readonly kind: 'storePending'; readonly pending: BoardBatch }
  | { readonly kind: 'storeDeleted'; readonly deleted: readonly ThreadID[] }
  | { readonly kind: 'setAlarm'; readonly delayMs: number }
  | { readonly kind: 'clearPending' }
  | { readonly kind: 'broadcast'; readonly batch: BoardBatch }
  | { readonly kind: 'broadcastBoardDeleted' };

export const restoreBoardBatch = (pending: BoardBatch | undefined, alarm: AlarmMark, deleted: readonly ThreadID[] | undefined): BoardBatchState => ({
  kind: 'idle',
  pending: pending ?? [],
  alarm,
  deleted: deleted ?? [],
});

export const changedThreadID = (change: BoardChange): ThreadID => {
  switch (change.kind) {
    case 'upsert':
      return change.thread.id;
    case 'deleted':
      return change.threadID;
    default: {
      const _exhaustive: never = change;
      return _exhaustive;
    }
  }
};

const stateRank = (state: ThreadState): number => {
  switch (state.kind) {
    case 'open':
      return 0;
    case 'full':
      return 1;
    case 'archived':
      return 2;
    case 'deleted':
      return 3;
    default: {
      const _exhaustive: never = state;
      return _exhaustive;
    }
  }
};

/** One version order for a thread row (the batch and the client cache): post count, last post, then state. */
export const compareThreadVersion = (a: Thread, b: Thread): number => a.postCount - b.postCount || a.lastPostedAt - b.lastPostedAt || stateRank(a.state) - stateRank(b.state);

/** Whether `next` should replace `current` (same thread): a deletion is final, otherwise a newer version wins. */
const supersedes = (current: BoardChange, next: BoardChange): boolean => {
  switch (current.kind) {
    case 'deleted':
      return false;
    case 'upsert':
      return next.kind === 'deleted' || compareThreadVersion(next.thread, current.thread) > 0;
    default: {
      const _exhaustive: never = current;
      return _exhaustive;
    }
  }
};

/** Keeps the newest change per thread; returns the same batch when nothing changes. */
export const mergeChange = (batch: BoardBatch, change: BoardChange): BoardBatch => {
  const id = changedThreadID(change);
  const current = batch.find((entry) => changedThreadID(entry) === id);
  if (current === undefined) return [...batch, change];
  if (!supersedes(current, change)) return batch;
  return batch.map((entry) => (entry === current ? change : entry));
};

const ANNOUNCING: BoardBatchState = { kind: 'announcing' };

const tombstone = (deleted: readonly ThreadID[], change: BoardChange): readonly ThreadID[] => (change.kind === 'deleted' ? [...deleted, change.threadID].slice(-MAX_TOMBSTONES) : deleted);

const onIdle = (state: Extract<BoardBatchState, { kind: 'idle' }>, event: BoardBatchEvent): BoardBatchState => {
  switch (event.kind) {
    case 'notify': {
      // A deleted thread stays deleted, even after the batch that carried the deletion was flushed.
      if (state.deleted.includes(changedThreadID(event.change))) return state;
      const pending = mergeChange(state.pending, event.change);
      if (pending === state.pending && state.alarm === 'set') return state;
      return { kind: 'queued', pending, alarm: state.alarm, deleted: tombstone(state.deleted, event.change) };
    }
    case 'alarm':
      return state.pending.length > 0 ? { kind: 'flushing', batch: state.pending } : state;
    case 'boardDeleted':
      return ANNOUNCING;
    default: {
      const _exhaustive: never = event;
      return _exhaustive;
    }
  }
};

/** A rebuilt state handles one event; every later event is a no-op. */
const onHandled = (state: Exclude<BoardBatchState, { kind: 'idle' }>, event: BoardBatchEvent): BoardBatchState => {
  switch (event.kind) {
    case 'notify':
    case 'alarm':
    case 'boardDeleted':
      return state;
    default: {
      const _exhaustive: never = event;
      return _exhaustive;
    }
  }
};

export const transition = (state: BoardBatchState, event: BoardBatchEvent): BoardBatchState => {
  switch (state.kind) {
    case 'idle':
      return onIdle(state, event);
    case 'queued':
    case 'flushing':
    case 'announcing':
      return onHandled(state, event);
    default: {
      const _exhaustive: never = state;
      return _exhaustive;
    }
  }
};

export const fx = (state: BoardBatchState): readonly BoardBatchEffect[] => {
  switch (state.kind) {
    case 'idle':
      return [];
    case 'queued': {
      const store: readonly BoardBatchEffect[] = [
        { kind: 'storePending', pending: state.pending },
        { kind: 'storeDeleted', deleted: state.deleted },
      ];
      return state.alarm === 'unset' ? [...store, { kind: 'setAlarm', delayMs: BOARD_BATCH_MS }] : store;
    }
    case 'flushing':
      return [{ kind: 'clearPending' }, { kind: 'broadcast', batch: state.batch }];
    case 'announcing':
      return [{ kind: 'broadcastBoardDeleted' }];
    default: {
      const _exhaustive: never = state;
      return _exhaustive;
    }
  }
};
