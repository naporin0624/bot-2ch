// The paging automaton of the thread view: range reads that fill the gaps between loaded posts (forward from a gap's
// start, backward from its end, the tail for Latest, from a post for a jump to it). Mirrors specs/thread-ranges.qnt. Single flight; a reader press
// while loading waits as the queued request (the newest press wins); an automatic read is dropped while loading or
// after a failure, so a failing read never retries by itself. Requests are intents: the window comes from the cache
// when the read starts (cache.ts rangeWindow).

export type RangeRequest =
  | { readonly kind: 'forward'; readonly to: number }
  | { readonly kind: 'backward'; readonly from: number }
  | { readonly kind: 'latest' }
  | { readonly kind: 'post'; readonly no: number };

export type PagingOrigin = 'reader' | 'auto';

export type PagingQueued = { readonly kind: 'none' } | { readonly kind: 'request'; readonly request: RangeRequest };

/** loading.phase: requested until the driver ran the fetch (`issued`), then inflight. */
export type PagingState =
  | { readonly kind: 'idle' }
  | { readonly kind: 'loading'; readonly request: RangeRequest; readonly phase: 'requested' | 'inflight'; readonly queued: PagingQueued }
  | { readonly kind: 'failed'; readonly request: RangeRequest };

export type PagingEvent =
  | { readonly kind: 'requested'; readonly request: RangeRequest; readonly origin: PagingOrigin }
  | { readonly kind: 'issued' }
  | { readonly kind: 'loaded' }
  | { readonly kind: 'failed' };

export type PagingEffect = { readonly kind: 'fetch'; readonly request: RangeRequest };

export const initialPaging: PagingState = { kind: 'idle' };

type Loading = Extract<PagingState, { kind: 'loading' }>;

const start = (request: RangeRequest): PagingState => ({ kind: 'loading', request, phase: 'requested', queued: { kind: 'none' } });

/** The read is over: the queued press goes next, else `otherwise`. */
const next = (state: Loading, otherwise: PagingState): PagingState => {
  switch (state.queued.kind) {
    case 'none':
      return otherwise;
    case 'request':
      return start(state.queued.request);
    default: {
      const _exhaustive: never = state.queued;
      return _exhaustive;
    }
  }
};

const onLoading = (state: Loading, event: PagingEvent): PagingState => {
  switch (event.kind) {
    case 'requested':
      return event.origin === 'reader' ? { ...state, queued: { kind: 'request', request: event.request } } : state;
    case 'issued':
      return state.phase === 'requested' ? { ...state, phase: 'inflight' } : state;
    case 'loaded':
      return next(state, initialPaging);
    case 'failed':
      return next(state, { kind: 'failed', request: state.request });
    default: {
      const _exhaustive: never = event;
      return _exhaustive;
    }
  }
};

/** Idle starts any request; after a failure only the reader's press does (no retry by itself). */
const onSettled = (state: Exclude<PagingState, Loading>, event: PagingEvent): PagingState => {
  switch (event.kind) {
    case 'requested':
      return state.kind === 'idle' || event.origin === 'reader' ? start(event.request) : state;
    case 'issued':
    case 'loaded':
    case 'failed':
      return state;
    default: {
      const _exhaustive: never = event;
      return _exhaustive;
    }
  }
};

export const transition = (state: PagingState, event: PagingEvent): PagingState => {
  switch (state.kind) {
    case 'idle':
    case 'failed':
      return onSettled(state, event);
    case 'loading':
      return onLoading(state, event);
    default: {
      const _exhaustive: never = state;
      return _exhaustive;
    }
  }
};

export const fx = (state: PagingState): readonly PagingEffect[] => {
  switch (state.kind) {
    case 'loading':
      return state.phase === 'requested' ? [{ kind: 'fetch', request: state.request }] : [];
    case 'idle':
    case 'failed':
      return [];
    default: {
      const _exhaustive: never = state;
      return _exhaustive;
    }
  }
};

/** The read in flight, for its button's pending look. */
export const loadingRequest = (state: PagingState): RangeRequest | undefined => (state.kind === 'loading' ? state.request : undefined);

/** The read that failed last, for the retry notice. */
export const failedRequest = (state: PagingState): RangeRequest | undefined => (state.kind === 'failed' ? state.request : undefined);
