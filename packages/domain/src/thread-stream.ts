// Client catch-up automaton behind useThreadStream (design spec §2.3). Mirrors specs/realtime-catchup.qnt.
// Long-lived driver: dispatch(event) = transition, effects = fx(state), transition(state, issued), then run
// the effects in order. `issued` acknowledges every effect except `connect`: the driver creates the socket
// while running `connect` and dispatches `dialed` with it before returning, so the dial is identified.

export const RECONNECT_BASE_MS = 500;
export const RECONNECT_CAP_MS = 30_000;
/** The driver dispatches `tick` this often while visible, and restarts the timer on a signal. */
export const PERIODIC_PULL_MS = 45_000;

export type Mark = 'requested' | 'started';

/** S is the socket handle; it is compared by identity. */
export type Dial<S> = { readonly kind: 'requested' } | { readonly kind: 'dialing'; readonly socket: S };

export type StreamPhase<S> =
  | { readonly kind: 'connecting'; readonly attempt: number; readonly dial: Dial<S> }
  | { readonly kind: 'open'; readonly socket: S }
  | { readonly kind: 'backoff'; readonly attempt: number; readonly delayMs: number; readonly timer: Mark }
  | { readonly kind: 'hidden' };

/** `retries` counts empty / failed pulls in a row; it sets the lag backoff. */
export type StreamPull =
  | { readonly kind: 'idle' }
  | { readonly kind: 'requested'; readonly retries: number }
  | { readonly kind: 'inflight'; readonly afterNo: number; readonly followUp: 'none' | 'needed'; readonly retries: number }
  | { readonly kind: 'lagging'; readonly retries: number; readonly delayMs: number; readonly timer: Mark };

export type StreamState<S> = {
  readonly phase: StreamPhase<S>;
  /** Last post no shown; starts at the SSR loader's last no. */
  readonly lastSeenNo: number;
  /** Highest lastNo a signal announced. */
  readonly targetNo: number;
  readonly pull: StreamPull;
  /** Sockets to close: abandoned dials and late opens. Emptied by `issued`. */
  readonly discard: readonly S[];
};

export type StreamEvent<S> =
  | { readonly kind: 'dialed'; readonly socket: S }
  | { readonly kind: 'opened'; readonly socket: S }
  | { readonly kind: 'dropped'; readonly socket: S; readonly jitter: number }
  | { readonly kind: 'retry' }
  | { readonly kind: 'signaled'; readonly lastNo: number }
  /** `lastNo` is the highest no in the page (null when empty); `hasMore` = the server cut the page. */
  | { readonly kind: 'pulled'; readonly lastNo: number | null; readonly hasMore: boolean; readonly jitter: number }
  | { readonly kind: 'pullFailed'; readonly jitter: number }
  | { readonly kind: 'lagRetry' }
  | { readonly kind: 'visible' }
  | { readonly kind: 'hidden' }
  | { readonly kind: 'online' }
  | { readonly kind: 'tick' }
  | { readonly kind: 'issued' };

export type StreamEffect<S> =
  | { readonly kind: 'closeSocket'; readonly socket: S }
  | { readonly kind: 'connect' }
  | { readonly kind: 'scheduleRetry'; readonly delayMs: number }
  | { readonly kind: 'pull'; readonly afterNo: number }
  | { readonly kind: 'schedulePullRetry'; readonly delayMs: number };

/** Exponential backoff with full jitter; `jitter` is a sample from [0, 1). */
export const backoffDelay = (attempt: number, jitter: number): number => Math.floor(jitter * Math.min(RECONNECT_CAP_MS, RECONNECT_BASE_MS * 2 ** attempt));

const requestDial = <S>(attempt: number): StreamPhase<S> => ({ kind: 'connecting', attempt, dial: { kind: 'requested' } });

export const initialStream = <S>(lastSeenNo: number): StreamState<S> => ({ phase: requestDial(0), lastSeenNo, targetNo: lastSeenNo, pull: { kind: 'idle' }, discard: [] });

export const isVisible = <S>(phase: StreamPhase<S>): boolean => phase.kind !== 'hidden';

const IDLE: StreamPull = { kind: 'idle' };

/** A pull trigger: start one, or mark the one in flight for a follow-up (single flight). */
const wantPull = (pull: StreamPull): StreamPull => {
  switch (pull.kind) {
    case 'idle':
      return { kind: 'requested', retries: 0 };
    case 'lagging':
      return { kind: 'requested', retries: pull.retries };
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

const discard = <S>(state: StreamState<S>, socket: S): StreamState<S> => ({ ...state, discard: [...state.discard, socket] });

/** The dial or open socket the phase is waiting on, if any. */
const currentSocket = <S>(phase: StreamPhase<S>): S | undefined => {
  switch (phase.kind) {
    case 'connecting':
      return phase.dial.kind === 'dialing' ? phase.dial.socket : undefined;
    case 'open':
      return phase.socket;
    case 'backoff':
    case 'hidden':
      return undefined;
    default: {
      const _exhaustive: never = phase;
      return _exhaustive;
    }
  }
};

const onDialed = <S>(state: StreamState<S>, socket: S): StreamState<S> => {
  const { phase } = state;
  return phase.kind === 'connecting' && phase.dial.kind === 'requested' ? { ...state, phase: { ...phase, dial: { kind: 'dialing', socket } } } : discard(state, socket);
};

/** Only the current dial opens the stream; any other socket that opens is closed and changes nothing else. */
const onOpened = <S>(state: StreamState<S>, socket: S): StreamState<S> => {
  const { phase } = state;
  if (currentSocket(phase) !== socket) return discard(state, socket);
  return phase.kind === 'open' ? state : { ...state, phase: { kind: 'open', socket }, pull: wantPull(state.pull) };
};

const onDropped = <S>(state: StreamState<S>, socket: S, jitter: number): StreamState<S> => {
  const { phase } = state;
  if (currentSocket(phase) !== socket) return state;
  const attempt = phase.kind === 'connecting' ? phase.attempt : 0;
  return { ...state, phase: { kind: 'backoff', attempt, delayMs: backoffDelay(attempt, jitter), timer: 'requested' } };
};

const onRetry = <S>(state: StreamState<S>, attempt: (backoff: Extract<StreamPhase<S>, { kind: 'backoff' }>) => number): StreamState<S> =>
  state.phase.kind === 'backoff' ? { ...state, phase: requestDial(attempt(state.phase)) } : state;

/** Hidden closes the current socket or dial; nothing reconnects until visible. */
const onHidden = <S>(state: StreamState<S>): StreamState<S> => {
  const socket = currentSocket(state.phase);
  const closed = socket === undefined ? state : discard(state, socket);
  return { ...closed, phase: { kind: 'hidden' }, pull: state.pull.kind === 'lagging' ? IDLE : state.pull };
};

const onVisible = <S>(state: StreamState<S>): StreamState<S> => (state.phase.kind === 'hidden' ? { ...state, phase: requestDial(0), pull: wantPull(state.pull) } : state);

const lag = (retries: number, jitter: number): StreamPull => ({ kind: 'lagging', retries: retries + 1, delayMs: backoffDelay(retries, jitter), timer: 'requested' });

const applyPage = <S>(state: StreamState<S>, inflight: Extract<StreamPull, { kind: 'inflight' }>, event: Extract<StreamEvent<S>, { kind: 'pulled' }>): StreamState<S> => {
  const seen = Math.max(state.lastSeenNo, event.lastNo ?? state.lastSeenNo);
  // An empty page short of a signalled lastNo is a lagging read: keep lastSeenNo and retry later.
  if (seen === state.lastSeenNo && state.lastSeenNo < state.targetNo) return { ...state, pull: lag(inflight.retries, event.jitter) };
  const again = event.hasMore || inflight.followUp === 'needed' || seen < state.targetNo;
  return { ...state, lastSeenNo: seen, targetNo: Math.max(state.targetNo, seen), pull: again ? { kind: 'requested', retries: 0 } : IDLE };
};

const onPulled = <S>(state: StreamState<S>, event: Extract<StreamEvent<S>, { kind: 'pulled' }>): StreamState<S> => (state.pull.kind === 'inflight' ? applyPage(state, state.pull, event) : state);

const onPullFailed = <S>(state: StreamState<S>, jitter: number): StreamState<S> => (state.pull.kind === 'inflight' ? { ...state, pull: lag(state.pull.retries, jitter) } : state);

const onLagRetry = <S>(state: StreamState<S>): StreamState<S> => (state.pull.kind === 'lagging' ? { ...state, pull: { kind: 'requested', retries: state.pull.retries } } : state);

const onSignaled = <S>(state: StreamState<S>, lastNo: number): StreamState<S> => ({
  ...state,
  targetNo: Math.max(state.targetNo, lastNo),
  pull: lastNo > state.lastSeenNo ? wantPull(state.pull) : state.pull,
});

const whenVisible = <S>(state: StreamState<S>): StreamPull => (isVisible(state.phase) ? wantPull(state.pull) : state.pull);

const pullOnIssued = (pull: StreamPull, lastSeenNo: number): StreamPull => {
  switch (pull.kind) {
    case 'requested':
      return { kind: 'inflight', afterNo: lastSeenNo, followUp: 'none', retries: pull.retries };
    case 'lagging':
      return { ...pull, timer: 'started' };
    case 'idle':
    case 'inflight':
      return pull;
    default: {
      const _exhaustive: never = pull;
      return _exhaustive;
    }
  }
};

const onIssued = <S>(state: StreamState<S>): StreamState<S> => ({
  ...state,
  phase: state.phase.kind === 'backoff' ? { ...state.phase, timer: 'started' } : state.phase,
  pull: pullOnIssued(state.pull, state.lastSeenNo),
  discard: [],
});

/** Events about the socket and the page's visibility. */
const onConnectionEvent = <S>(state: StreamState<S>, event: Extract<StreamEvent<S>, { kind: 'dialed' | 'opened' | 'dropped' | 'retry' | 'visible' | 'hidden' | 'online' }>): StreamState<S> => {
  switch (event.kind) {
    case 'dialed':
      return onDialed(state, event.socket);
    case 'opened':
      return onOpened(state, event.socket);
    case 'dropped':
      return onDropped(state, event.socket, event.jitter);
    case 'retry':
      return onRetry(state, (backoff) => backoff.attempt + 1);
    case 'visible':
      return onVisible(state);
    case 'hidden':
      return onHidden(state);
    case 'online':
      return { ...onRetry(state, () => 0), pull: whenVisible(state) };
    default: {
      const _exhaustive: never = event;
      return _exhaustive;
    }
  }
};

/** Events about pulling posts. */
const onPullEvent = <S>(state: StreamState<S>, event: Extract<StreamEvent<S>, { kind: 'signaled' | 'pulled' | 'pullFailed' | 'lagRetry' | 'tick' | 'issued' }>): StreamState<S> => {
  switch (event.kind) {
    case 'signaled':
      return onSignaled(state, event.lastNo);
    case 'pulled':
      return onPulled(state, event);
    case 'pullFailed':
      return onPullFailed(state, event.jitter);
    case 'lagRetry':
      return onLagRetry(state);
    case 'tick':
      return { ...state, pull: whenVisible(state) };
    case 'issued':
      return onIssued(state);
    default: {
      const _exhaustive: never = event;
      return _exhaustive;
    }
  }
};

// oxlint-disable-next-line complexity -- one case label per event kind, routed to two handlers
export const transition = <S>(state: StreamState<S>, event: StreamEvent<S>): StreamState<S> => {
  switch (event.kind) {
    case 'dialed':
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
    case 'issued':
      return onPullEvent(state, event);
    default: {
      const _exhaustive: never = event;
      return _exhaustive;
    }
  }
};

const phaseFx = <S>(phase: StreamPhase<S>): readonly StreamEffect<S>[] => {
  switch (phase.kind) {
    case 'connecting':
      return phase.dial.kind === 'requested' ? [{ kind: 'connect' }] : [];
    case 'backoff':
      return phase.timer === 'requested' ? [{ kind: 'scheduleRetry', delayMs: phase.delayMs }] : [];
    case 'open':
    case 'hidden':
      return [];
    default: {
      const _exhaustive: never = phase;
      return _exhaustive;
    }
  }
};

const pullFx = <S>(state: StreamState<S>): readonly StreamEffect<S>[] => {
  const { pull } = state;
  switch (pull.kind) {
    case 'requested':
      return [{ kind: 'pull', afterNo: state.lastSeenNo }];
    case 'lagging':
      return pull.timer === 'requested' ? [{ kind: 'schedulePullRetry', delayMs: pull.delayMs }] : [];
    case 'idle':
    case 'inflight':
      return [];
    default: {
      const _exhaustive: never = pull;
      return _exhaustive;
    }
  }
};

/** Close discarded sockets first, then the connection effect, then the pull. */
export const fx = <S>(state: StreamState<S>): readonly StreamEffect<S>[] => [
  ...state.discard.map((socket): StreamEffect<S> => ({ kind: 'closeSocket', socket })),
  ...phaseFx(state.phase),
  ...pullFx(state),
];
