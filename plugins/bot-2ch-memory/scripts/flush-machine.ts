export const MAX_ATTEMPTS = 3;

type Idle = { readonly kind: 'idle' };
type Claimed = { readonly kind: 'claimed'; readonly batchID: string; readonly body: string };
type Posting = { readonly kind: 'posting'; readonly batchID: string; readonly body: string; readonly threadID: string; readonly attempt: number };
type Rollover = { readonly kind: 'rollover'; readonly batchID: string; readonly body: string; readonly part: number; readonly attempt: number };
type Done = { readonly kind: 'done'; readonly batchID: string };
type Empty = { readonly kind: 'empty' };
type Failed = { readonly kind: 'failed'; readonly batchID: string };

export type FlushState = Idle | Claimed | Posting | Rollover | Done | Empty | Failed;

export type FlushEvent =
  | { readonly kind: 'claimed'; readonly batchID: string; readonly body: string }
  | { readonly kind: 'nothingToClaim' }
  | { readonly kind: 'threadResolved'; readonly threadID: string }
  | { readonly kind: 'posted' }
  | { readonly kind: 'threadFull'; readonly part: number }
  | { readonly kind: 'transientError' }
  | { readonly kind: 'fatalError' };

export type FlushEffect =
  | { readonly kind: 'claim' }
  | { readonly kind: 'resolveThread' }
  | { readonly kind: 'post'; readonly threadID: string; readonly body: string; readonly idempotencyKey: string }
  | { readonly kind: 'createNextPart'; readonly part: number; readonly body: string; readonly idempotencyKey: string }
  | { readonly kind: 'discard'; readonly batchID: string }
  | { readonly kind: 'restore'; readonly batchID: string }
  | { readonly kind: 'none' };

const idempotencyKeyOf = (batchID: string): string => `mem-${batchID}`;

const failedOf = (batchID: string): Failed => ({ kind: 'failed', batchID });

/** Another try while attempts remain; the batch fails once MAX_ATTEMPTS calls have failed. */
const retry = <S extends Posting | Rollover>(state: S): S | Failed => (state.attempt < MAX_ATTEMPTS ? { ...state, attempt: state.attempt + 1 } : failedOf(state.batchID));

const fromIdle = (state: Idle, event: FlushEvent): FlushState => {
  switch (event.kind) {
    case 'claimed':
      return { kind: 'claimed', batchID: event.batchID, body: event.body };
    case 'nothingToClaim':
      return { kind: 'empty' };
    case 'threadResolved':
    case 'posted':
    case 'threadFull':
    case 'transientError':
    case 'fatalError':
      return state;
    default: {
      const _exhaustive: never = event;
      return _exhaustive;
    }
  }
};

const fromClaimed = (state: Claimed, event: FlushEvent): FlushState => {
  switch (event.kind) {
    case 'threadResolved':
      return { kind: 'posting', batchID: state.batchID, body: state.body, threadID: event.threadID, attempt: 1 };
    case 'transientError':
    case 'fatalError':
      return failedOf(state.batchID);
    case 'claimed':
    case 'nothingToClaim':
    case 'posted':
    case 'threadFull':
      return state;
    default: {
      const _exhaustive: never = event;
      return _exhaustive;
    }
  }
};

const fromPosting = (state: Posting, event: FlushEvent): FlushState => {
  switch (event.kind) {
    case 'posted':
      return { kind: 'done', batchID: state.batchID };
    case 'threadFull':
      return { kind: 'rollover', batchID: state.batchID, body: state.body, part: event.part, attempt: 1 };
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

const fromRollover = (state: Rollover, event: FlushEvent): FlushState => {
  switch (event.kind) {
    case 'posted':
      return { kind: 'done', batchID: state.batchID };
    case 'transientError':
      return retry(state);
    case 'fatalError':
      return failedOf(state.batchID);
    case 'claimed':
    case 'nothingToClaim':
    case 'threadResolved':
    case 'threadFull':
      return state;
    default: {
      const _exhaustive: never = event;
      return _exhaustive;
    }
  }
};

/** done, empty and failed are terminal: the driver stops after their effect. */
export const transition = (state: FlushState, event: FlushEvent): FlushState => {
  switch (state.kind) {
    case 'idle':
      return fromIdle(state, event);
    case 'claimed':
      return fromClaimed(state, event);
    case 'posting':
      return fromPosting(state, event);
    case 'rollover':
      return fromRollover(state, event);
    case 'done':
    case 'empty':
    case 'failed':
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
      return { kind: 'resolveThread' };
    case 'posting':
      return { kind: 'post', threadID: state.threadID, body: state.body, idempotencyKey: idempotencyKeyOf(state.batchID) };
    case 'rollover':
      return { kind: 'createNextPart', part: state.part, body: state.body, idempotencyKey: idempotencyKeyOf(state.batchID) };
    case 'failed':
      return { kind: 'restore', batchID: state.batchID };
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
