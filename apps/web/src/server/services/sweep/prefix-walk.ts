import type { StorageUnavailableError } from '@bot-2ch/domain/errors';
import { ResultAsync, err, ok } from 'neverthrow';
import type { Result } from 'neverthrow';

// Mirrors specs/prefix-walk.qnt. One Cron run over an R2 prefix: read where the last run stopped, list a page,
// settle it (the per-object automaton deletes or keeps each object), and either list on, stop at the page limit
// (mark the last key), or reach the end (clear the mark, so the next run starts from the first key again). The
// cursor, page count and failures live here, so the driver only runs fx and feeds results back.

export type WalkLimits = { readonly pageSize: number; readonly maxPages: number };

/** O is a listed object; only its key moves the cursor. */
export type PrefixWalk<O extends { readonly key: string }> =
  | { readonly kind: 'reading'; readonly limits: WalkLimits; readonly failures: number }
  | { readonly kind: 'listing'; readonly limits: WalkLimits; readonly startAfter: string | undefined; readonly page: number; readonly failures: number }
  | {
      readonly kind: 'settling';
      readonly limits: WalkLimits;
      readonly startAfter: string | undefined;
      readonly page: number;
      readonly failures: number;
      readonly objects: readonly O[];
      readonly more: boolean;
    }
  | { readonly kind: 'marking'; readonly mark: string | undefined; readonly failures: number }
  | { readonly kind: 'finished'; readonly failures: number }
  | { readonly kind: 'failed'; readonly error: StorageUnavailableError };

export type PrefixWalkEvent<O extends { readonly key: string }> =
  | { readonly kind: 'markRead'; readonly startAfter: string | undefined }
  | { readonly kind: 'listed'; readonly objects: readonly O[]; readonly more: boolean }
  /** The page is settled; `failures` objects could not be. */
  | { readonly kind: 'settled'; readonly failures: number }
  | { readonly kind: 'marked' }
  /** Reading or writing the mark, the listing or a page's owners failed: the run stops; the next resumes from the old mark. */
  | { readonly kind: 'storageFailed'; readonly error: StorageUnavailableError };

export type PrefixWalkEffect<O extends { readonly key: string }> =
  | { readonly kind: 'readMark' }
  | { readonly kind: 'list'; readonly startAfter: string | undefined; readonly limit: number }
  | { readonly kind: 'settle'; readonly objects: readonly O[] }
  | { readonly kind: 'writeMark'; readonly mark: string | undefined };

export const start = <O extends { readonly key: string }>(limits: WalkLimits): PrefixWalk<O> => ({ kind: 'reading', limits, failures: 0 });

type Of<O extends { readonly key: string }, K extends PrefixWalk<O>['kind']> = Extract<PrefixWalk<O>, { kind: K }>;

const onReading = <O extends { readonly key: string }>(state: Of<O, 'reading'>, event: PrefixWalkEvent<O>): PrefixWalk<O> => {
  switch (event.kind) {
    case 'markRead':
      return { kind: 'listing', limits: state.limits, startAfter: event.startAfter, page: 1, failures: state.failures };
    case 'storageFailed':
      return { kind: 'failed', error: event.error };
    case 'listed':
    case 'settled':
    case 'marked':
      return state;
    default: {
      const _exhaustive: never = event;
      return _exhaustive;
    }
  }
};

const onListing = <O extends { readonly key: string }>(state: Of<O, 'listing'>, event: PrefixWalkEvent<O>): PrefixWalk<O> => {
  switch (event.kind) {
    case 'listed':
      return { ...state, kind: 'settling', objects: event.objects, more: event.more };
    case 'storageFailed':
      return { kind: 'failed', error: event.error };
    case 'markRead':
    case 'settled':
    case 'marked':
      return state;
    default: {
      const _exhaustive: never = event;
      return _exhaustive;
    }
  }
};

/** After a page: the end clears the mark, the page limit marks the last key, otherwise the next page. */
const afterPage = <O extends { readonly key: string }>(state: Of<O, 'settling'>, failed: number): PrefixWalk<O> => {
  const failures = state.failures + failed;
  if (!state.more) return { kind: 'marking', mark: undefined, failures };
  const last = state.objects.at(-1)?.key ?? state.startAfter;
  if (state.page >= state.limits.maxPages) return { kind: 'marking', mark: last, failures };
  return { kind: 'listing', limits: state.limits, startAfter: last, page: state.page + 1, failures };
};

const onSettling = <O extends { readonly key: string }>(state: Of<O, 'settling'>, event: PrefixWalkEvent<O>): PrefixWalk<O> => {
  switch (event.kind) {
    case 'settled':
      return afterPage(state, event.failures);
    case 'storageFailed':
      return { kind: 'failed', error: event.error };
    case 'markRead':
    case 'listed':
    case 'marked':
      return state;
    default: {
      const _exhaustive: never = event;
      return _exhaustive;
    }
  }
};

const onMarking = <O extends { readonly key: string }>(state: Of<O, 'marking'>, event: PrefixWalkEvent<O>): PrefixWalk<O> => {
  switch (event.kind) {
    case 'marked':
      return { kind: 'finished', failures: state.failures };
    case 'storageFailed':
      return { kind: 'failed', error: event.error };
    case 'markRead':
    case 'listed':
    case 'settled':
      return state;
    default: {
      const _exhaustive: never = event;
      return _exhaustive;
    }
  }
};

export const transition = <O extends { readonly key: string }>(state: PrefixWalk<O>, event: PrefixWalkEvent<O>): PrefixWalk<O> => {
  switch (state.kind) {
    case 'reading':
      return onReading(state, event);
    case 'listing':
      return onListing(state, event);
    case 'settling':
      return onSettling(state, event);
    case 'marking':
      return onMarking(state, event);
    case 'finished':
    case 'failed':
      return state;
    default: {
      const _exhaustive: never = state;
      return _exhaustive;
    }
  }
};

export const fx = <O extends { readonly key: string }>(state: PrefixWalk<O>): readonly PrefixWalkEffect<O>[] => {
  switch (state.kind) {
    case 'reading':
      return [{ kind: 'readMark' }];
    case 'listing':
      return [{ kind: 'list', startAfter: state.startAfter, limit: state.limits.pageSize }];
    case 'settling':
      return [{ kind: 'settle', objects: state.objects }];
    case 'marking':
      return [{ kind: 'writeMark', mark: state.mark }];
    case 'finished':
    case 'failed':
      return [];
    default: {
      const _exhaustive: never = state;
      return _exhaustive;
    }
  }
};

type Storage<T> = ResultAsync<T, StorageUnavailableError>;

/** What a walk needs from one prefix: its mark in D1, R2's listing, and the per-object settling. */
export interface WalkPorts<O extends { readonly key: string }> {
  readMark(): Storage<string | undefined>;
  list(startAfter: string | undefined, limit: number): Storage<{ readonly objects: readonly O[]; readonly more: boolean }>;
  /** Settles every object of a page and counts those that failed; fails as a whole when it cannot decide any. */
  settle(objects: readonly O[]): Storage<number>;
  writeMark(mark: string | undefined): Storage<void>;
}

const failedWith = <O extends { readonly key: string }>(error: StorageUnavailableError): PrefixWalkEvent<O> => ({ kind: 'storageFailed', error });

const run = async <O extends { readonly key: string }>(effect: PrefixWalkEffect<O>, ports: WalkPorts<O>): Promise<PrefixWalkEvent<O>> => {
  switch (effect.kind) {
    case 'readMark':
      return ports.readMark().match<PrefixWalkEvent<O>>((startAfter) => ({ kind: 'markRead', startAfter }), failedWith);
    case 'list':
      return ports.list(effect.startAfter, effect.limit).match<PrefixWalkEvent<O>>((page) => ({ kind: 'listed', objects: page.objects, more: page.more }), failedWith);
    case 'settle':
      return ports.settle(effect.objects).match<PrefixWalkEvent<O>>((failures) => ({ kind: 'settled', failures }), failedWith);
    case 'writeMark':
      return ports.writeMark(effect.mark).match<PrefixWalkEvent<O>>(() => ({ kind: 'marked' }), failedWith);
    default: {
      const _exhaustive: never = effect;
      return _exhaustive;
    }
  }
};

/** The result of a finished or failed run; undefined while the walk still has work. */
const outcome = <O extends { readonly key: string }>(state: PrefixWalk<O>): Result<number, StorageUnavailableError> | undefined => {
  switch (state.kind) {
    case 'finished':
      return ok(state.failures);
    case 'failed':
      return err(state.error);
    case 'reading':
    case 'listing':
    case 'settling':
    case 'marking':
      return undefined;
    default: {
      const _exhaustive: never = state;
      return _exhaustive;
    }
  }
};

const drive = async <O extends { readonly key: string }>(ports: WalkPorts<O>, limits: WalkLimits): Promise<Result<number, StorageUnavailableError>> => {
  let state = start<O>(limits);
  for (;;) {
    const done = outcome(state);
    if (done !== undefined) return done;
    for (const effect of fx(state)) state = transition(state, await run(effect, ports));
  }
};

/** The driver: one run of the walk; the failures of objects that could not be settled, or the storage error. */
export const runPrefixWalk = <O extends { readonly key: string }>(ports: WalkPorts<O>, limits: WalkLimits): Storage<number> =>
  ResultAsync.fromSafePromise(drive(ports, limits)).andThen((result) => result);
