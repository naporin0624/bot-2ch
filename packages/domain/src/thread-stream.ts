// Client catch-up automaton behind useThreadStream (design spec §2.3). Mirrors specs/realtime-catchup.qnt.
// Long-lived driver: dispatch(event) = transition, effects = fx(state), then transition(state, issued),
// then run the effects. `issued` moves every `requested` mark to `started`, so an effect runs once.

export const RECONNECT_BASE_MS = 500;
export const RECONNECT_CAP_MS = 30_000;
export const LAG_RETRY_MS = 1000;
/** The driver dispatches `tick` this often while visible, and restarts the timer on a signal. */
export const PERIODIC_PULL_MS = 45_000;

export type Mark = 'requested' | 'started';

/** S is the socket handle; it is compared by identity. */
export type StreamPhase<S> =
  | { readonly kind: 'connecting'; readonly attempt: number; readonly dial: Mark }
  | { readonly kind: 'open'; readonly socket: S }
  | { readonly kind: 'backoff'; readonly attempt: number; readonly delayMs: number; readonly timer: Mark }
  | { readonly kind: 'closing'; readonly socket: S }
  | { readonly kind: 'hidden' };

export type StreamPull =
  | { readonly kind: 'idle' }
  | { readonly kind: 'requested' }
  | { readonly kind: 'inflight'; readonly afterNo: number; readonly followUp: 'none' | 'needed' }
  | { readonly kind: 'lagging'; readonly timer: Mark };

export type StreamState<S> = {
  readonly phase: StreamPhase<S>;
  /** Last post no shown; starts at the SSR loader's last no. */
  readonly lastSeenNo: number;
  /** Highest lastNo a signal announced. */
  readonly targetNo: number;
  readonly pull: StreamPull;
};

export type StreamEvent<S> =
  | { readonly kind: 'opened'; readonly socket: S }
  | { readonly kind: 'dropped'; readonly socket: S; readonly jitter: number }
  | { readonly kind: 'retry' }
  | { readonly kind: 'signaled'; readonly lastNo: number }
  /** `lastNo` is the highest no in the page (null when empty); `hasMore` = the server cut the page. */
  | { readonly kind: 'pulled'; readonly lastNo: number | null; readonly hasMore: boolean }
  | { readonly kind: 'pullFailed' }
  | { readonly kind: 'lagRetry' }
  | { readonly kind: 'visible' }
  | { readonly kind: 'hidden' }
  | { readonly kind: 'online' }
  | { readonly kind: 'tick' }
  | { readonly kind: 'issued' };

export type StreamEffect<S> =
  | { readonly kind: 'connect' }
  | { readonly kind: 'pull'; readonly afterNo: number }
  | { readonly kind: 'scheduleRetry'; readonly delayMs: number }
  | { readonly kind: 'schedulePullRetry'; readonly delayMs: number }
  | { readonly kind: 'closeSocket'; readonly socket: S };

/** Exponential backoff with full jitter; `jitter` is a sample from [0, 1). */
export const backoffDelay = (attempt: number, jitter: number): number => Math.floor(jitter * Math.min(RECONNECT_CAP_MS, RECONNECT_BASE_MS * 2 ** attempt));

export const initialStream = <S>(lastSeenNo: number): StreamState<S> => ({
  phase: { kind: 'connecting', attempt: 0, dial: 'requested' },
  lastSeenNo,
  targetNo: lastSeenNo,
  pull: { kind: 'idle' },
});

export const isVisible = <S>(phase: StreamPhase<S>): boolean => {
  switch (phase.kind) {
    case 'connecting':
    case 'open':
    case 'backoff':
      return true;
    case 'closing':
    case 'hidden':
      return false;
    default: {
      const _exhaustive: never = phase;
      return _exhaustive;
    }
  }
};

const REQUESTED: StreamPull = { kind: 'requested' };
const IDLE: StreamPull = { kind: 'idle' };

/** A pull trigger: start one, or mark the one in flight for a follow-up (single flight). */
const wantPull = (pull: StreamPull): StreamPull => {
  switch (pull.kind) {
    case 'idle':
    case 'lagging':
      return REQUESTED;
    case 'requested':
      return pull;
    case 'inflight':
      return { ...pull, followUp: 'needed' };
    default: {
      const _exhaustive: never = pull;
      return _exhaustive;
    }
  }
};

const reconnect = <S>(attempt: number): StreamPhase<S> => ({ kind: 'connecting', attempt, dial: 'requested' });

const phaseOnOpened = <S>(phase: StreamPhase<S>, socket: S): StreamPhase<S> => {
  switch (phase.kind) {
    case 'connecting':
      return { kind: 'open', socket };
    case 'backoff':
    case 'hidden':
      return { kind: 'closing', socket };
    case 'open':
    case 'closing':
      return phase;
    default: {
      const _exhaustive: never = phase;
      return _exhaustive;
    }
  }
};

const phaseOnDropped = <S>(phase: StreamPhase<S>, socket: S, jitter: number): StreamPhase<S> => {
  switch (phase.kind) {
    case 'connecting':
      return { kind: 'backoff', attempt: phase.attempt, delayMs: backoffDelay(phase.attempt, jitter), timer: 'requested' };
    case 'open':
      return phase.socket === socket ? { kind: 'backoff', attempt: 0, delayMs: backoffDelay(0, jitter), timer: 'requested' } : phase;
    case 'backoff':
    case 'closing':
    case 'hidden':
      return phase;
    default: {
      const _exhaustive: never = phase;
      return _exhaustive;
    }
  }
};

const phaseOnRetry = <S>(phase: StreamPhase<S>, attempt: (backoff: Extract<StreamPhase<S>, { kind: 'backoff' }>) => number): StreamPhase<S> => {
  switch (phase.kind) {
    case 'backoff':
      return reconnect(attempt(phase));
    case 'connecting':
    case 'open':
    case 'closing':
    case 'hidden':
      return phase;
    default: {
      const _exhaustive: never = phase;
      return _exhaustive;
    }
  }
};

const phaseOnHidden = <S>(phase: StreamPhase<S>): StreamPhase<S> => {
  switch (phase.kind) {
    case 'open':
      return { kind: 'closing', socket: phase.socket };
    case 'connecting':
    case 'backoff':
      return { kind: 'hidden' };
    case 'closing':
    case 'hidden':
      return phase;
    default: {
      const _exhaustive: never = phase;
      return _exhaustive;
    }
  }
};

const phaseOnIssued = <S>(phase: StreamPhase<S>): StreamPhase<S> => {
  switch (phase.kind) {
    case 'connecting':
      return { ...phase, dial: 'started' };
    case 'backoff':
      return { ...phase, timer: 'started' };
    case 'closing':
      return { kind: 'hidden' };
    case 'open':
    case 'hidden':
      return phase;
    default: {
      const _exhaustive: never = phase;
      return _exhaustive;
    }
  }
};

const pullOnIssued = (pull: StreamPull, lastSeenNo: number): StreamPull => {
  switch (pull.kind) {
    case 'requested':
      return { kind: 'inflight', afterNo: lastSeenNo, followUp: 'none' };
    case 'lagging':
      return { kind: 'lagging', timer: 'started' };
    case 'idle':
    case 'inflight':
      return pull;
    default: {
      const _exhaustive: never = pull;
      return _exhaustive;
    }
  }
};

const LAGGING: StreamPull = { kind: 'lagging', timer: 'requested' };

const applyPage = <S>(state: StreamState<S>, inflight: Extract<StreamPull, { kind: 'inflight' }>, lastNo: number | null, hasMore: boolean): StreamState<S> => {
  const seen = Math.max(state.lastSeenNo, lastNo ?? state.lastSeenNo);
  // An empty page short of a signalled lastNo is a lagging read: keep lastSeenNo and retry later.
  if (seen === state.lastSeenNo && state.lastSeenNo < state.targetNo) return { ...state, pull: LAGGING };
  const again = hasMore || inflight.followUp === 'needed' || seen < state.targetNo;
  return { ...state, lastSeenNo: seen, targetNo: Math.max(state.targetNo, seen), pull: again ? REQUESTED : IDLE };
};

const onPulled = <S>(state: StreamState<S>, lastNo: number | null, hasMore: boolean): StreamState<S> => {
  const { pull } = state;
  switch (pull.kind) {
    case 'inflight':
      return applyPage(state, pull, lastNo, hasMore);
    case 'idle':
    case 'requested':
    case 'lagging':
      return state;
    default: {
      const _exhaustive: never = pull;
      return { ...state, pull: _exhaustive };
    }
  }
};

const pullOnFailed = (pull: StreamPull): StreamPull => {
  switch (pull.kind) {
    case 'inflight':
      return LAGGING;
    case 'idle':
    case 'requested':
    case 'lagging':
      return pull;
    default: {
      const _exhaustive: never = pull;
      return _exhaustive;
    }
  }
};

const pullOnLagRetry = (pull: StreamPull): StreamPull => {
  switch (pull.kind) {
    case 'lagging':
      return REQUESTED;
    case 'idle':
    case 'requested':
    case 'inflight':
      return pull;
    default: {
      const _exhaustive: never = pull;
      return _exhaustive;
    }
  }
};

const pullOnHidden = (pull: StreamPull): StreamPull => {
  switch (pull.kind) {
    case 'lagging':
      return IDLE;
    case 'idle':
    case 'requested':
    case 'inflight':
      return pull;
    default: {
      const _exhaustive: never = pull;
      return _exhaustive;
    }
  }
};

const onVisible = <S>(state: StreamState<S>): StreamState<S> => {
  const { phase } = state;
  switch (phase.kind) {
    case 'hidden':
      return { ...state, phase: reconnect(0), pull: wantPull(state.pull) };
    case 'connecting':
    case 'open':
    case 'backoff':
    case 'closing':
      return state;
    default: {
      const _exhaustive: never = phase;
      return { ...state, phase: _exhaustive };
    }
  }
};

const onSignaled = <S>(state: StreamState<S>, lastNo: number): StreamState<S> => ({
  ...state,
  targetNo: Math.max(state.targetNo, lastNo),
  pull: lastNo > state.lastSeenNo ? wantPull(state.pull) : state.pull,
});

const whenVisible = <S>(state: StreamState<S>, pull: StreamPull): StreamPull => (isVisible(state.phase) ? wantPull(pull) : pull);

/** Events about the socket and the page's visibility. */
const onConnectionEvent = <S>(state: StreamState<S>, event: Extract<StreamEvent<S>, { kind: 'opened' | 'dropped' | 'retry' | 'visible' | 'hidden' | 'online' }>): StreamState<S> => {
  switch (event.kind) {
    case 'opened':
      return { ...state, phase: phaseOnOpened(state.phase, event.socket), pull: state.phase.kind === 'connecting' ? wantPull(state.pull) : state.pull };
    case 'dropped':
      return { ...state, phase: phaseOnDropped(state.phase, event.socket, event.jitter) };
    case 'retry':
      return { ...state, phase: phaseOnRetry(state.phase, (backoff) => backoff.attempt + 1) };
    case 'visible':
      return onVisible(state);
    case 'hidden':
      return { ...state, phase: phaseOnHidden(state.phase), pull: pullOnHidden(state.pull) };
    case 'online':
      return { ...state, phase: phaseOnRetry(state.phase, () => 0), pull: whenVisible(state, state.pull) };
    default: {
      const _exhaustive: never = event;
      return _exhaustive;
    }
  }
};

/** Events about pulling posts. */
const onPullEvent = <S>(state: StreamState<S>, event: Extract<StreamEvent<S>, { kind: 'signaled' | 'pulled' | 'pullFailed' | 'lagRetry' | 'tick' }>): StreamState<S> => {
  switch (event.kind) {
    case 'signaled':
      return onSignaled(state, event.lastNo);
    case 'pulled':
      return onPulled(state, event.lastNo, event.hasMore);
    case 'pullFailed':
      return { ...state, pull: pullOnFailed(state.pull) };
    case 'lagRetry':
      return { ...state, pull: pullOnLagRetry(state.pull) };
    case 'tick':
      return { ...state, pull: whenVisible(state, state.pull) };
    default: {
      const _exhaustive: never = event;
      return _exhaustive;
    }
  }
};

// oxlint-disable-next-line complexity -- one case label per event kind, routed to two handlers
export const transition = <S>(state: StreamState<S>, event: StreamEvent<S>): StreamState<S> => {
  switch (event.kind) {
    case 'opened':
    case 'dropped':
    case 'retry':
    case 'visible':
    case 'hidden':
    case 'online':
      return onConnectionEvent(state, event);
    case 'signaled':
    case 'pulled':
    case 'pullFailed':
    case 'lagRetry':
    case 'tick':
      return onPullEvent(state, event);
    case 'issued':
      return { ...state, phase: phaseOnIssued(state.phase), pull: pullOnIssued(state.pull, state.lastSeenNo) };
    default: {
      const _exhaustive: never = event;
      return _exhaustive;
    }
  }
};

const phaseFx = <S>(phase: StreamPhase<S>): readonly StreamEffect<S>[] => {
  switch (phase.kind) {
    case 'connecting':
      return phase.dial === 'requested' ? [{ kind: 'connect' }] : [];
    case 'backoff':
      return phase.timer === 'requested' ? [{ kind: 'scheduleRetry', delayMs: phase.delayMs }] : [];
    case 'closing':
      return [{ kind: 'closeSocket', socket: phase.socket }];
    case 'open':
    case 'hidden':
      return [];
    default: {
      const _exhaustive: never = phase;
      return [_exhaustive];
    }
  }
};

const pullFx = <S>(state: StreamState<S>): readonly StreamEffect<S>[] => {
  const { pull } = state;
  switch (pull.kind) {
    case 'requested':
      return [{ kind: 'pull', afterNo: state.lastSeenNo }];
    case 'lagging':
      return pull.timer === 'requested' ? [{ kind: 'schedulePullRetry', delayMs: LAG_RETRY_MS }] : [];
    case 'idle':
    case 'inflight':
      return [];
    default: {
      const _exhaustive: never = pull;
      return [_exhaustive];
    }
  }
};

/** Connection effects first, then the pull. */
export const fx = <S>(state: StreamState<S>): readonly StreamEffect<S>[] => [...phaseFx(state.phase), ...pullFx(state)];
