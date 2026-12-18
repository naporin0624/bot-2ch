import type { Thread, ThreadID } from '@bot-2ch/domain/model';

// Board room batching (design spec §2.3; specs/room.qnt module boardBatch). The DO hibernates, so each notify
// and alarm rebuilds the state from ctx.storage (pending) and the runtime alarm, runs one transition, runs fx
// once when the state changed (a new reference), and drops the state.

/** BOARD_BATCH_MS after the first change, the alarm sends every pending change at once. */
export const BOARD_BATCH_MS = 1000;

export type BoardChange = { readonly kind: 'upsert'; readonly thread: Thread } | { readonly kind: 'deleted'; readonly threadID: ThreadID };

/** At most one change per thread. */
export type BoardBatch = readonly BoardChange[];

export type AlarmMark = 'unset' | 'set';

export type BoardBatchState =
  | { readonly kind: 'idle'; readonly pending: BoardBatch; readonly alarm: AlarmMark }
  | { readonly kind: 'queued'; readonly pending: BoardBatch; readonly alarm: AlarmMark }
  | { readonly kind: 'flushing'; readonly batch: BoardBatch };

export type BoardBatchEvent = { readonly kind: 'notify'; readonly change: BoardChange } | { readonly kind: 'alarm' };

export type BoardBatchEffect =
  | { readonly kind: 'storePending'; readonly pending: BoardBatch }
  | { readonly kind: 'setAlarm'; readonly delayMs: number }
  | { readonly kind: 'clearPending' }
  | { readonly kind: 'broadcast'; readonly batch: BoardBatch };

export const restoreBoardBatch = (pending: BoardBatch | undefined, alarm: AlarmMark): BoardBatchState => ({ kind: 'idle', pending: pending ?? [], alarm });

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

/** Whether `next` should replace `current` (same thread): a deletion is final, otherwise the larger postCount wins. */
const supersedes = (current: BoardChange, next: BoardChange): boolean => {
  switch (current.kind) {
    case 'deleted':
      return false;
    case 'upsert':
      return next.kind === 'deleted' || next.thread.postCount > current.thread.postCount;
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

const onIdle = (state: Extract<BoardBatchState, { kind: 'idle' }>, event: BoardBatchEvent): BoardBatchState => {
  switch (event.kind) {
    case 'notify': {
      const pending = mergeChange(state.pending, event.change);
      return pending === state.pending && state.alarm === 'set' ? state : { kind: 'queued', pending, alarm: state.alarm };
    }
    case 'alarm':
      return state.pending.length > 0 ? { kind: 'flushing', batch: state.pending } : state;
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
      const store: BoardBatchEffect = { kind: 'storePending', pending: state.pending };
      return state.alarm === 'unset' ? [store, { kind: 'setAlarm', delayMs: BOARD_BATCH_MS }] : [store];
    }
    case 'flushing':
      return [{ kind: 'clearPending' }, { kind: 'broadcast', batch: state.batch }];
    default: {
      const _exhaustive: never = state;
      return _exhaustive;
    }
  }
};
