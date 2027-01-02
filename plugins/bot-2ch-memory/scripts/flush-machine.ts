export const MAX_ATTEMPTS = 3;
/** A deleted or moved thread found again under the same key takes one more resolution each, so this leaves room for a few. */
export const MAX_RESOLVES = 5;

/** The thread the last post met, and why the batch has to look for another one. */
export type Past = { readonly reason: 'full' | 'gone' | 'refused'; readonly threadID: string };

type Idle = { readonly kind: 'idle' };
type Claimed = { readonly kind: 'claimed'; readonly batchID: string; readonly body: string; readonly resolves: number; readonly past: Past | null };
type Posting = { readonly kind: 'posting'; readonly batchID: string; readonly body: string; readonly threadID: string; readonly attempt: number; readonly resolves: number };
type Done = { readonly kind: 'done'; readonly batchID: string };
type Empty = { readonly kind: 'empty' };
type Failed = { readonly kind: 'failed'; readonly batchID: string };
type Refused = { readonly kind: 'refused'; readonly batchID: string };

export type FlushState = Idle | Claimed | Posting | Done | Empty | Failed | Refused;

export type FlushEvent =
  | { readonly kind: 'claimed'; readonly batchID: string; readonly body: string }
  | { readonly kind: 'nothingToClaim' }
  | { readonly kind: 'threadResolved'; readonly threadID: string }
  | { readonly kind: 'posted' }
  | { readonly kind: 'threadFull' }
  | { readonly kind: 'threadGone' }
  /** The rules of the thread refuse the record. */
  | { readonly kind: 'threadRefused' }
  /** The board refuses this record on any thread, and would again. */
  | { readonly kind: 'recordRefused' }
  | { readonly kind: 'transientError' }
  | { readonly kind: 'fatalError' };

export type FlushEffect =
  | { readonly kind: 'claim' }
  | { readonly kind: 'resolveThread'; readonly past: Past | null }
  | { readonly kind: 'post'; readonly threadID: string; readonly body: string; readonly idempotencyKey: string }
  | { readonly kind: 'discard'; readonly batchID: string }
  | { readonly kind: 'restore'; readonly batchID: string }
  | { readonly kind: 'setAside'; readonly batchID: string }
  | { readonly kind: 'none' };

const idempotencyKeyOf = (batchID: string): string => `mem-${batchID}`;

const failedOf = (batchID: string): Failed => ({ kind: 'failed', batchID });

/** Another try while attempts remain; the batch fails once MAX_ATTEMPTS calls have failed. */
const retry = (state: Posting): Posting | Failed => (state.attempt < MAX_ATTEMPTS ? { ...state, attempt: state.attempt + 1 } : failedOf(state.batchID));

/** Back to resolving the thread, past the one the post met; the batch fails once MAX_RESOLVES resolutions are used. */
const reresolve = (state: Posting, reason: Past['reason']): Claimed | Failed =>
  state.resolves < MAX_RESOLVES ? { kind: 'claimed', batchID: state.batchID, body: state.body, resolves: state.resolves + 1, past: { reason, threadID: state.threadID } } : failedOf(state.batchID);

// oxlint-disable-next-line complexity -- one case label per event kind; two of them change the state
const fromIdle = (state: Idle, event: FlushEvent): FlushState => {
  switch (event.kind) {
    case 'claimed':
      return { kind: 'claimed', batchID: event.batchID, body: event.body, resolves: 1, past: null };
    case 'nothingToClaim':
      return { kind: 'empty' };
    case 'threadResolved':
    case 'posted':
    case 'threadFull':
    case 'threadGone':
    case 'threadRefused':
    case 'recordRefused':
    case 'transientError':
    case 'fatalError':
      return state;
    default: {
      const _exhaustive: never = event;
      return _exhaustive;
    }
  }
};

// oxlint-disable-next-line complexity -- one case label per event kind; three of them change the state
const fromClaimed = (state: Claimed, event: FlushEvent): FlushState => {
  switch (event.kind) {
    case 'threadResolved':
      return { kind: 'posting', batchID: state.batchID, body: state.body, threadID: event.threadID, attempt: 1, resolves: state.resolves };
    case 'transientError':
    case 'fatalError':
      return failedOf(state.batchID);
    case 'claimed':
    case 'nothingToClaim':
    case 'posted':
    case 'threadFull':
    case 'threadGone':
    case 'threadRefused':
    case 'recordRefused':
      return state;
    default: {
      const _exhaustive: never = event;
      return _exhaustive;
    }
  }
};

// oxlint-disable-next-line complexity -- one case label per event kind; seven of them change the state
const fromPosting = (state: Posting, event: FlushEvent): FlushState => {
  switch (event.kind) {
    case 'posted':
      return { kind: 'done', batchID: state.batchID };
    case 'threadFull':
      return reresolve(state, 'full');
    case 'threadGone':
      return reresolve(state, 'gone');
    case 'threadRefused':
      return reresolve(state, 'refused');
    case 'recordRefused':
      return { kind: 'refused', batchID: state.batchID };
    case 'transientError':
      return retry(state);
    case 'fatalError':
      return failedOf(state.batchID);
    case 'claimed':
    case 'nothingToClaim':
    case 'threadResolved':
      return state;
    default: {
      const _exhaustive: never = event;
      return _exhaustive;
    }
  }
};

/** done, empty, failed and refused are terminal: the driver stops after their effect. */
export const transition = (state: FlushState, event: FlushEvent): FlushState => {
  switch (state.kind) {
    case 'idle':
      return fromIdle(state, event);
    case 'claimed':
      return fromClaimed(state, event);
    case 'posting':
      return fromPosting(state, event);
    case 'done':
    case 'empty':
    case 'failed':
    case 'refused':
      return state;
    default: {
      const _exhaustive: never = state;
      return _exhaustive;
    }
  }
};

export const fx = (state: FlushState): FlushEffect => {
  switch (state.kind) {
    case 'idle':
      return { kind: 'claim' };
    case 'claimed':
      return { kind: 'resolveThread', past: state.past };
    case 'posting':
      return { kind: 'post', threadID: state.threadID, body: state.body, idempotencyKey: idempotencyKeyOf(state.batchID) };
    case 'failed':
      return { kind: 'restore', batchID: state.batchID };
    case 'refused':
      return { kind: 'setAside', batchID: state.batchID };
    case 'done':
      return { kind: 'discard', batchID: state.batchID };
    case 'empty':
      return { kind: 'none' };
    default: {
      const _exhaustive: never = state;
      return _exhaustive;
    }
  }
};
