import { err, ok } from 'neverthrow';
import type { Result } from 'neverthrow';
import { ThreadArchivedError, ThreadFullError, ThreadNotFoundError } from './errors';
import { MAX_POSTS_PER_THREAD } from './limits';
import type { EpochMillis, PostNo, Thread, ThreadID, ThreadState } from './model';

// Mirrors specs/thread-numbering.qnt. Rebuilt per request from the D1 row: the driver runs one
// transition, then fx once when the state changed (ignored events return the same reference).

export type ThreadLifecycle =
  | { readonly kind: 'open'; readonly lastNo: number }
  | { readonly kind: 'full' }
  | { readonly kind: 'archived'; readonly lastNo: number }
  | { readonly kind: 'deleted'; readonly lastNo: number; readonly deletedAt: EpochMillis };

export type ThreadEvent = { readonly kind: 'posted' } | { readonly kind: 'archive' } | { readonly kind: 'delete'; readonly at: EpochMillis };

export type ThreadEffect = { readonly kind: 'notifyPosted'; readonly lastNo: number } | { readonly kind: 'notifyDeleted' } | { readonly kind: 'purgeAttachments' };

export type PostDecision = { readonly kind: 'number'; readonly no: PostNo } | { readonly kind: 'duplicate'; readonly no: PostNo };

export const lastNoOf = (state: ThreadLifecycle): number => {
  switch (state.kind) {
    case 'full':
      return MAX_POSTS_PER_THREAD;
    case 'open':
    case 'archived':
    case 'deleted':
      return state.lastNo;
    default: {
      const _exhaustive: never = state;
      return _exhaustive;
    }
  }
};

const onOpen = (state: Extract<ThreadLifecycle, { kind: 'open' }>, event: ThreadEvent): ThreadLifecycle => {
  switch (event.kind) {
    case 'posted':
      return state.lastNo + 1 >= MAX_POSTS_PER_THREAD ? { kind: 'full' } : { kind: 'open', lastNo: state.lastNo + 1 };
    case 'archive':
      return { kind: 'archived', lastNo: state.lastNo };
    case 'delete':
      return { kind: 'deleted', lastNo: state.lastNo, deletedAt: event.at };
    default: {
      const _exhaustive: never = event;
      return _exhaustive;
    }
  }
};

const onFull = (state: Extract<ThreadLifecycle, { kind: 'full' }>, event: ThreadEvent): ThreadLifecycle => {
  switch (event.kind) {
    case 'posted':
      return state;
    case 'archive':
      return { kind: 'archived', lastNo: MAX_POSTS_PER_THREAD };
    case 'delete':
      return { kind: 'deleted', lastNo: MAX_POSTS_PER_THREAD, deletedAt: event.at };
    default: {
      const _exhaustive: never = event;
      return _exhaustive;
    }
  }
};

const onArchived = (state: Extract<ThreadLifecycle, { kind: 'archived' }>, event: ThreadEvent): ThreadLifecycle => {
  switch (event.kind) {
    case 'posted':
    case 'archive':
      return state;
    case 'delete':
      return { kind: 'deleted', lastNo: state.lastNo, deletedAt: event.at };
    default: {
      const _exhaustive: never = event;
      return _exhaustive;
    }
  }
};

const onDeleted = (state: Extract<ThreadLifecycle, { kind: 'deleted' }>, event: ThreadEvent): ThreadLifecycle => {
  switch (event.kind) {
    case 'posted':
    case 'archive':
    case 'delete':
      return state;
    default: {
      const _exhaustive: never = event;
      return _exhaustive;
    }
  }
};

export const transition = (state: ThreadLifecycle, event: ThreadEvent): ThreadLifecycle => {
  switch (state.kind) {
    case 'open':
      return onOpen(state, event);
    case 'full':
      return onFull(state, event);
    case 'archived':
      return onArchived(state, event);
    case 'deleted':
      return onDeleted(state, event);
    default: {
      const _exhaustive: never = state;
      return _exhaustive;
    }
  }
};

export const fx = (state: ThreadLifecycle): readonly ThreadEffect[] => {
  switch (state.kind) {
    case 'open':
    case 'full':
      return [{ kind: 'notifyPosted', lastNo: lastNoOf(state) }];
    case 'archived':
      return [];
    case 'deleted':
      return [{ kind: 'notifyDeleted' }, { kind: 'purgeAttachments' }];
    default: {
      const _exhaustive: never = state;
      return _exhaustive;
    }
  }
};

export const fromThread = (thread: Pick<Thread, 'postCount' | 'state'>): ThreadLifecycle => {
  const { state } = thread;
  switch (state.kind) {
    case 'open':
      return { kind: 'open', lastNo: thread.postCount };
    case 'full':
      return { kind: 'full' };
    case 'archived':
      return { kind: 'archived', lastNo: thread.postCount };
    case 'deleted':
      return { kind: 'deleted', lastNo: thread.postCount, deletedAt: state.deletedAt };
    default: {
      const _exhaustive: never = state;
      return _exhaustive;
    }
  }
};

export const toThreadState = (state: ThreadLifecycle): ThreadState => {
  switch (state.kind) {
    case 'open':
    case 'full':
    case 'archived':
      return { kind: state.kind };
    case 'deleted':
      return { kind: 'deleted', deletedAt: state.deletedAt };
    default: {
      const _exhaustive: never = state;
      return _exhaustive;
    }
  }
};

type DecideError = ThreadFullError | ThreadArchivedError | ThreadNotFoundError;

/** The idempotency-key lookup wins over the cap, so a retry after the thread filled still answers `duplicate`. */
export const decidePost = (threadID: ThreadID, state: ThreadLifecycle, duplicateOf?: PostNo): Result<PostDecision, DecideError> => {
  if (state.kind === 'deleted') return err(new ThreadNotFoundError(threadID));
  if (duplicateOf !== undefined) return ok({ kind: 'duplicate', no: duplicateOf });
  switch (state.kind) {
    case 'open':
      return ok({ kind: 'number', no: (state.lastNo + 1) as PostNo });
    case 'full':
      return err(new ThreadFullError(threadID));
    case 'archived':
      return err(new ThreadArchivedError(threadID));
    default: {
      const _exhaustive: never = state;
      return _exhaustive;
    }
  }
};
