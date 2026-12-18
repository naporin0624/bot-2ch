// Client catch-up automaton behind useThreadStream / useBoardStream (design spec §2.3). Mirrors
// specs/realtime-catchup.qnt (connection and pull) and specs/stream-lifecycle.qnt (heartbeat, tick, board frames,
// post re-reads, StrictMode teardown). Long-lived driver: dispatch(event) = transition, effects = fx(state),
// transition(state, issued), then run the effects in order. `issued` acknowledges every effect except `connect`:
// the driver creates the socket while running `connect` and dispatches `dialed` with it before returning.
// Every timer carries a seq (the heartbeat its socket too): a stale timer fires and is ignored here. A frame or
// signal while a timer runs is only recorded (framed / bumped); the timer re-arms when it fires, so a busy room
// never piles up pending timers.

export const RECONNECT_BASE_MS = 500;
export const RECONNECT_CAP_MS = 30_000;
/** The driver dispatches `tick` this often; a signal defers the next pull by one period. */
export const PERIODIC_PULL_MS = 45_000;
/** Quiet time on an open socket before the client pings; the room answers `pong` without waking (auto-response). */
export const HEARTBEAT_IDLE_MS = 30_000;
/** How long a ping may go unanswered before the socket counts as half-open and is redialled. */
export const HEARTBEAT_TIMEOUT_MS = 10_000;
/** Retries of a failed post re-read; the next failure gives it up (the post keeps its old version until a reload). */
export const MAX_REREAD_RETRIES = 5;

export type Mark = 'requested' | 'started';

/** S is the socket handle; it is compared by identity. */
export type Dial<S> = { readonly kind: 'requested' } | { readonly kind: 'dialing'; readonly socket: S };

/**
 * quiet: waiting HEARTBEAT_IDLE_MS for any frame (`framed`: one came after the timer started, so it re-arms instead
 * of pinging); pinging: a ping is out, waiting HEARTBEAT_TIMEOUT_MS for any frame.
 */
export type Heartbeat = { readonly kind: 'quiet'; readonly seq: number; readonly timer: Mark; readonly framed: boolean } | { readonly kind: 'pinging'; readonly seq: number; readonly timer: Mark };

export type StreamPhase<S> =
  | { readonly kind: 'connecting'; readonly attempt: number; readonly dial: Dial<S> }
  | { readonly kind: 'open'; readonly socket: S; readonly heartbeat: Heartbeat }
  | { readonly kind: 'backoff'; readonly attempt: number; readonly delayMs: number; readonly timer: Mark }
  | { readonly kind: 'hidden' };

/** `retries` counts empty / failed pulls in a row; it sets the lag backoff. `since`: board frames that came during the pull. */
export type StreamPull<F> =
  | { readonly kind: 'idle' }
  | { readonly kind: 'requested'; readonly retries: number }
  | { readonly kind: 'inflight'; readonly afterNo: number; readonly followUp: 'none' | 'needed'; readonly retries: number; readonly since: readonly F[] }
  | { readonly kind: 'lagging'; readonly retries: number; readonly delayMs: number; readonly timer: Mark };

/** The periodic pull's timer: only the tick with the current seq counts; a bumped one re-arms instead of pulling. */
export type Ticker = { readonly seq: number; readonly timer: Mark; readonly bumped: boolean };

/** Re-reading a post a moderator deleted (the `deleted` signal); a failed read is retried with backoff up to MAX_REREAD_RETRIES, a 404 ends it. */
export type Reread = {
  readonly no: number;
  readonly retries: number;
  readonly step: { readonly kind: 'requested' } | { readonly kind: 'inflight' } | { readonly kind: 'waiting'; readonly delayMs: number; readonly timer: Mark };
};

/** terminating: a teardown is scheduled (a microtask) and a remount cancels it (StrictMode). */
export type Life = { readonly kind: 'running' } | { readonly kind: 'terminating'; readonly timer: Mark } | { readonly kind: 'terminated'; readonly release: Mark };

/** F is a board frame (row metadata); the thread stream has none. */
export type StreamState<S, F = never> = {
  readonly phase: StreamPhase<S>;
  /** Last post no shown; starts at the SSR loader's last no. */
  readonly lastSeenNo: number;
  /** Highest lastNo a signal announced. */
  readonly targetNo: number;
  readonly pull: StreamPull<F>;
  /** Sockets to close: abandoned dials and late opens. Emptied by `issued`. */
  readonly discard: readonly S[];
  readonly ticker: Ticker;
  /** Board frames to write into the cache. Emptied by `issued`. */
  readonly frames: readonly F[];
  readonly rereads: readonly Reread[];
  readonly life: Life;
};

export type StreamEvent<S, F = never> =
  | { readonly kind: 'dialed'; readonly socket: S }
  | { readonly kind: 'opened'; readonly socket: S }
  | { readonly kind: 'dropped'; readonly socket: S; readonly jitter: number }
  | { readonly kind: 'retry' }
  | { readonly kind: 'signaled'; readonly lastNo: number }
  /** `lastNo` is the highest no in the page (omitted when empty); `hasMore` = the server cut the page. */
  | { readonly kind: 'pulled'; readonly lastNo?: number; readonly hasMore: boolean; readonly jitter: number }
  | { readonly kind: 'pullFailed'; readonly jitter: number }
  | { readonly kind: 'lagRetry' }
  | { readonly kind: 'visible' }
  | { readonly kind: 'hidden' }
  | { readonly kind: 'online' }
  | { readonly kind: 'tick'; readonly seq: number }
  /** Any frame on a socket (a signal, or the `pong` to our ping). */
  | { readonly kind: 'frame'; readonly socket: S }
  | { readonly kind: 'heartbeatDue'; readonly socket: S; readonly seq: number; readonly jitter: number }
  | { readonly kind: 'framed'; readonly frame: F }
  | { readonly kind: 'postDeleted'; readonly no: number }
  | { readonly kind: 'reread'; readonly no: number }
  /** GET answered 404: the post or its thread is gone, so asking again cannot help. */
  | { readonly kind: 'rereadGone'; readonly no: number }
  | { readonly kind: 'rereadFailed'; readonly no: number; readonly jitter: number }
  | { readonly kind: 'rereadRetry'; readonly no: number }
  | { readonly kind: 'terminateRequested' }
  /** The next mount; `visibility` is the page's, so a restart in a background tab does not dial. */
  | { readonly kind: 'terminateCancelled'; readonly visibility: 'visible' | 'hidden' }
  | { readonly kind: 'teardownDue' }
  | { readonly kind: 'issued' };

export type StreamEffect<S, F = never> =
  | { readonly kind: 'closeSocket'; readonly socket: S }
  | { readonly kind: 'connect' }
  | { readonly kind: 'scheduleRetry'; readonly delayMs: number }
  | { readonly kind: 'sendPing'; readonly socket: S }
  | { readonly kind: 'scheduleHeartbeat'; readonly socket: S; readonly seq: number; readonly delayMs: number }
  | { readonly kind: 'scheduleTick'; readonly seq: number; readonly delayMs: number }
  | { readonly kind: 'applyFrame'; readonly frame: F }
  | { readonly kind: 'pull'; readonly afterNo: number }
  | { readonly kind: 'schedulePullRetry'; readonly delayMs: number }
  | { readonly kind: 'rereadPost'; readonly no: number }
  | { readonly kind: 'scheduleRereadRetry'; readonly no: number; readonly delayMs: number }
  | { readonly kind: 'scheduleTeardown' }
  | { readonly kind: 'release' };

/** Exponential backoff with full jitter; `jitter` is a sample from [0, 1). */
export const backoffDelay = (attempt: number, jitter: number): number => Math.floor(jitter * Math.min(RECONNECT_CAP_MS, RECONNECT_BASE_MS * 2 ** attempt));

const requestDial = <S>(attempt: number): StreamPhase<S> => ({ kind: 'connecting', attempt, dial: { kind: 'requested' } });

const RUNNING: Life = { kind: 'running' };

export const initialStream = <S, F = never>(lastSeenNo: number): StreamState<S, F> => ({
  phase: requestDial(0),
  lastSeenNo,
  targetNo: lastSeenNo,
  pull: { kind: 'idle' },
  discard: [],
  ticker: { seq: 0, timer: 'requested', bumped: false },
  frames: [],
  rereads: [],
  life: RUNNING,
});

export const isVisible = <S>(phase: StreamPhase<S>): boolean => phase.kind !== 'hidden';

/** A pull trigger: start one, or mark the one in flight for a follow-up (single flight). */
const wantPull = <F>(pull: StreamPull<F>): StreamPull<F> => {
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

type State<S, F> = StreamState<S, F>;
type Event<S, F> = StreamEvent<S, F>;
type Pick<S, F, K extends Event<S, F>['kind']> = Extract<Event<S, F>, { kind: K }>;

const discard = <S, F>(state: State<S, F>, socket: S): State<S, F> => ({ ...state, discard: [...state.discard, socket] });

/** A quiet heartbeat with a new timer. */
const quietFrom = (seq: number): Heartbeat => ({ kind: 'quiet', seq, timer: 'requested', framed: false });

/** The next periodic tick: a new seq and timer. */
const restartTick = <S, F>(state: State<S, F>): State<S, F> => ({ ...state, ticker: { seq: state.ticker.seq + 1, timer: 'requested', bumped: false } });

/** A signal defers the periodic pull (design spec §2.3): the started timer re-arms when it fires. */
const bumpTick = <S, F>(state: State<S, F>): State<S, F> => (state.ticker.timer === 'started' ? { ...state, ticker: { ...state.ticker, bumped: true } } : state);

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

const backoffFrom = <S, F>(state: State<S, F>, attempt: number, jitter: number): State<S, F> => ({
  ...state,
  phase: { kind: 'backoff', attempt, delayMs: backoffDelay(attempt, jitter), timer: 'requested' },
});

const onDialed = <S, F>(state: State<S, F>, socket: S): State<S, F> => {
  const { phase } = state;
  return phase.kind === 'connecting' && phase.dial.kind === 'requested' ? { ...state, phase: { ...phase, dial: { kind: 'dialing', socket } } } : discard(state, socket);
};

/** Only the current dial opens the stream; any other socket that opens is closed and changes nothing else. */
const onOpened = <S, F>(state: State<S, F>, socket: S): State<S, F> => {
  const { phase } = state;
  if (currentSocket(phase) !== socket) return discard(state, socket);
  return phase.kind === 'open' ? state : { ...state, phase: { kind: 'open', socket, heartbeat: quietFrom(0) }, pull: wantPull(state.pull) };
};

const onDropped = <S, F>(state: State<S, F>, socket: S, jitter: number): State<S, F> => {
  const { phase } = state;
  if (currentSocket(phase) !== socket) return state;
  return backoffFrom(state, phase.kind === 'connecting' ? phase.attempt : 0, jitter);
};

const onRetry = <S, F>(state: State<S, F>, attempt: (backoff: Extract<StreamPhase<S>, { kind: 'backoff' }>) => number): State<S, F> =>
  state.phase.kind === 'backoff' ? { ...state, phase: requestDial(attempt(state.phase)) } : state;

/** Hidden closes the current socket or dial; nothing reconnects until visible. */
const onHidden = <S, F>(state: State<S, F>): State<S, F> => {
  const socket = currentSocket(state.phase);
  const closed = socket === undefined ? state : discard(state, socket);
  return { ...closed, phase: { kind: 'hidden' }, pull: state.pull.kind === 'lagging' ? { kind: 'idle' } : state.pull };
};

const onVisible = <S, F>(state: State<S, F>): State<S, F> => (state.phase.kind === 'hidden' ? { ...state, phase: requestDial(0), pull: wantPull(state.pull) } : state);

const whenVisible = <S, F>(state: State<S, F>): StreamPull<F> => (isVisible(state.phase) ? wantPull(state.pull) : state.pull);

/** A frame proves the socket alive: pinging → quiet with a new timer; quiet → marked framed, keeping its timer. */
const heartbeatOnFrame = (heartbeat: Heartbeat): Heartbeat => {
  switch (heartbeat.kind) {
    case 'quiet':
      return heartbeat.timer === 'started' ? { ...heartbeat, framed: true } : heartbeat;
    case 'pinging':
      return quietFrom(heartbeat.seq + 1);
    default: {
      const _exhaustive: never = heartbeat;
      return _exhaustive;
    }
  }
};

const onFrame = <S, F>(state: State<S, F>, socket: S): State<S, F> => {
  const { phase } = state;
  if (phase.kind !== 'open' || phase.socket !== socket) return state;
  return { ...state, phase: { ...phase, heartbeat: heartbeatOnFrame(phase.heartbeat) } };
};

/** The current heartbeat timer: quiet → ping; pinging (no frame since the ping) → the socket is half-open. */
const onHeartbeatDue = <S, F>(state: State<S, F>, event: Pick<S, F, 'heartbeatDue'>): State<S, F> => {
  const { phase } = state;
  if (phase.kind !== 'open' || phase.socket !== event.socket || phase.heartbeat.seq !== event.seq) return state;
  const { heartbeat } = phase;
  switch (heartbeat.kind) {
    case 'quiet':
      return { ...state, phase: { ...phase, heartbeat: heartbeat.framed ? quietFrom(event.seq + 1) : { kind: 'pinging', seq: event.seq + 1, timer: 'requested' } } };
    case 'pinging':
      return backoffFrom(discard(state, phase.socket), 0, event.jitter);
    default: {
      const _exhaustive: never = heartbeat;
      return _exhaustive;
    }
  }
};

/** Events about the socket and the page's visibility. */
const onConnectionEvent = <S, F>(state: State<S, F>, event: Pick<S, F, 'dialed' | 'opened' | 'dropped' | 'retry' | 'visible' | 'hidden' | 'online' | 'frame' | 'heartbeatDue'>): State<S, F> => {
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
    case 'frame':
      return onFrame(state, event.socket);
    case 'heartbeatDue':
      return onHeartbeatDue(state, event);
    default: {
      const _exhaustive: never = event;
      return _exhaustive;
    }
  }
};

const lag = <F>(retries: number, jitter: number): StreamPull<F> => ({ kind: 'lagging', retries: retries + 1, delayMs: backoffDelay(retries, jitter), timer: 'requested' });

const applyPage = <S, F>(state: State<S, F>, inflight: Extract<StreamPull<F>, { kind: 'inflight' }>, event: Pick<S, F, 'pulled'>): State<S, F> => {
  // The refetch may have read before the frames that came while it ran: they go on again after it.
  const replayed = { ...state, frames: [...state.frames, ...inflight.since] };
  const seen = Math.max(state.lastSeenNo, event.lastNo ?? state.lastSeenNo);
  // An empty page short of a signalled lastNo is a lagging read: keep lastSeenNo and retry later.
  if (seen === state.lastSeenNo && state.lastSeenNo < state.targetNo) return { ...replayed, pull: lag(inflight.retries, event.jitter) };
  const again = event.hasMore || inflight.followUp === 'needed' || seen < state.targetNo;
  return { ...replayed, lastSeenNo: seen, targetNo: Math.max(state.targetNo, seen), pull: again ? { kind: 'requested', retries: 0 } : { kind: 'idle' } };
};

const onPulled = <S, F>(state: State<S, F>, event: Pick<S, F, 'pulled'>): State<S, F> => (state.pull.kind === 'inflight' ? applyPage(state, state.pull, event) : state);

const onPullFailed = <S, F>(state: State<S, F>, jitter: number): State<S, F> => (state.pull.kind === 'inflight' ? { ...state, pull: lag(state.pull.retries, jitter) } : state);

const onLagRetry = <S, F>(state: State<S, F>): State<S, F> => (state.pull.kind === 'lagging' ? { ...state, pull: { kind: 'requested', retries: state.pull.retries } } : state);

const onSignaled = <S, F>(state: State<S, F>, lastNo: number): State<S, F> => ({
  ...bumpTick(state),
  targetNo: Math.max(state.targetNo, lastNo),
  pull: lastNo > state.lastSeenNo ? wantPull(state.pull) : state.pull,
});

const onTick = <S, F>(state: State<S, F>, seq: number): State<S, F> => {
  if (seq !== state.ticker.seq) return state;
  return state.ticker.bumped ? restartTick(state) : { ...restartTick(state), pull: whenVisible(state) };
};

/** A board frame goes into the cache now, and again after a refetch that is reading while it came. */
const onFramed = <S, F>(state: State<S, F>, frame: F): State<S, F> => {
  const { pull } = state;
  return { ...bumpTick(state), frames: [...state.frames, frame], pull: pull.kind === 'inflight' ? { ...pull, since: [...pull.since, frame] } : pull };
};

/** Events about pulling posts and board rows. */
const onPullEvent = <S, F>(state: State<S, F>, event: Pick<S, F, 'signaled' | 'pulled' | 'pullFailed' | 'lagRetry' | 'tick' | 'framed'>): State<S, F> => {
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
      return onTick(state, event.seq);
    case 'framed':
      return onFramed(state, event.frame);
    default: {
      const _exhaustive: never = event;
      return _exhaustive;
    }
  }
};

/** Replaces the entry for `no` when `update` returns one for it; the same state otherwise. */
const updateReread = <S, F>(state: State<S, F>, no: number, update: (reread: Reread) => Reread | undefined | 'drop'): State<S, F> => {
  const entry = state.rereads.find((reread) => reread.no === no);
  const updated = entry === undefined ? undefined : update(entry);
  if (updated === undefined) return state;
  return { ...state, rereads: updated === 'drop' ? state.rereads.filter((reread) => reread !== entry) : state.rereads.map((reread) => (reread === entry ? updated : reread)) };
};

const onPostDeleted = <S, F>(state: State<S, F>, no: number): State<S, F> => {
  const restarted = bumpTick(state);
  return state.rereads.some((reread) => reread.no === no) ? restarted : { ...restarted, rereads: [...state.rereads, { no, retries: 0, step: { kind: 'requested' } }] };
};

/** An answer (done or gone) ends the inflight read. */
const dropInflight = (reread: Reread): 'drop' | undefined => (reread.step.kind === 'inflight' ? 'drop' : undefined);

/** A failed read waits with backoff; one at the retry cap is given up. */
const onRereadFailed = (reread: Reread, jitter: number): Reread | 'drop' | undefined => {
  if (reread.step.kind !== 'inflight') return undefined;
  if (reread.retries >= MAX_REREAD_RETRIES) return 'drop';
  return { no: reread.no, retries: reread.retries + 1, step: { kind: 'waiting', delayMs: backoffDelay(reread.retries, jitter), timer: 'requested' } };
};

/** Events about re-reading deleted posts. */
const onRereadEvent = <S, F>(state: State<S, F>, event: Pick<S, F, 'postDeleted' | 'reread' | 'rereadGone' | 'rereadFailed' | 'rereadRetry'>): State<S, F> => {
  switch (event.kind) {
    case 'postDeleted':
      return onPostDeleted(state, event.no);
    case 'reread':
    case 'rereadGone':
      return updateReread(state, event.no, dropInflight);
    case 'rereadFailed':
      return updateReread(state, event.no, (reread) => onRereadFailed(reread, event.jitter));
    case 'rereadRetry':
      return updateReread(state, event.no, (reread) => (reread.step.kind === 'waiting' ? { ...reread, step: { kind: 'requested' } } : undefined));
    default: {
      const _exhaustive: never = event;
      return _exhaustive;
    }
  }
};

const onLifeEvent = <S, F>(state: State<S, F>, event: Pick<S, F, 'terminateRequested' | 'terminateCancelled' | 'teardownDue'>): State<S, F> => {
  const terminating = state.life.kind === 'terminating';
  switch (event.kind) {
    case 'terminateRequested':
      return terminating ? state : { ...state, life: { kind: 'terminating', timer: 'requested' } };
    case 'terminateCancelled':
      return terminating ? { ...state, life: RUNNING } : state;
    case 'teardownDue':
      return terminating ? { ...state, life: { kind: 'terminated', release: 'requested' } } : state;
    default: {
      const _exhaustive: never = event;
      return _exhaustive;
    }
  }
};

const pullOnIssued = <F>(pull: StreamPull<F>, lastSeenNo: number): StreamPull<F> => {
  switch (pull.kind) {
    case 'requested':
      return { kind: 'inflight', afterNo: lastSeenNo, followUp: 'none', retries: pull.retries, since: [] };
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

const phaseOnIssued = <S>(phase: StreamPhase<S>): StreamPhase<S> => {
  switch (phase.kind) {
    case 'backoff':
      return { ...phase, timer: 'started' };
    case 'open':
      return { ...phase, heartbeat: { ...phase.heartbeat, timer: 'started' } };
    case 'connecting':
    case 'hidden':
      return phase;
    default: {
      const _exhaustive: never = phase;
      return _exhaustive;
    }
  }
};

const rereadOnIssued = (reread: Reread): Reread => {
  const { step } = reread;
  switch (step.kind) {
    case 'requested':
      return { ...reread, step: { kind: 'inflight' } };
    case 'waiting':
      return { ...reread, step: { ...step, timer: 'started' } };
    case 'inflight':
      return reread;
    default: {
      const _exhaustive: never = step;
      return _exhaustive;
    }
  }
};

const onIssued = <S, F>(state: State<S, F>): State<S, F> => ({
  ...state,
  phase: phaseOnIssued(state.phase),
  pull: pullOnIssued(state.pull, state.lastSeenNo),
  discard: [],
  ticker: { ...state.ticker, timer: 'started' },
  frames: [],
  rereads: state.rereads.map(rereadOnIssued),
  life: state.life.kind === 'terminating' ? { ...state.life, timer: 'started' } : state.life,
});

// oxlint-disable-next-line complexity -- one case label per event kind, routed to four handlers
const onLive = <S, F>(state: State<S, F>, event: Event<S, F>): State<S, F> => {
  switch (event.kind) {
    case 'dialed':
    case 'opened':
    case 'dropped':
    case 'retry':
    case 'visible':
    case 'hidden':
    case 'online':
    case 'frame':
    case 'heartbeatDue':
      return onConnectionEvent(state, event);
    case 'signaled':
    case 'pulled':
    case 'pullFailed':
    case 'lagRetry':
    case 'tick':
    case 'framed':
      return onPullEvent(state, event);
    case 'postDeleted':
    case 'reread':
    case 'rereadGone':
    case 'rereadFailed':
    case 'rereadRetry':
      return onRereadEvent(state, event);
    case 'terminateRequested':
    case 'terminateCancelled':
    case 'teardownDue':
      return onLifeEvent(state, event);
    case 'issued':
      return onIssued(state);
    default: {
      const _exhaustive: never = event;
      return _exhaustive;
    }
  }
};

/** A remount after the teardown (React Activity) starts over from what the page already shows; hidden, it waits. */
const restart = <S, F>(state: State<S, F>, visibility: 'visible' | 'hidden'): State<S, F> => ({
  ...initialStream<S, F>(state.lastSeenNo),
  phase: visibility === 'hidden' ? { kind: 'hidden' } : requestDial(0),
  targetNo: state.targetNo,
  ticker: { seq: state.ticker.seq + 1, timer: 'requested', bumped: false },
});

/** Everything is released: only the release mark and a remount change anything. */
// oxlint-disable-next-line complexity -- one case label per event kind
const onTerminated = <S, F>(state: State<S, F>, release: Mark, event: Event<S, F>): State<S, F> => {
  switch (event.kind) {
    case 'issued':
      return release === 'requested' ? { ...state, life: { kind: 'terminated', release: 'started' } } : state;
    case 'terminateCancelled':
      return restart(state, event.visibility);
    // Late socket events, timers and responses of a released stream, and a second terminate.
    case 'dialed':
    case 'opened':
    case 'dropped':
    case 'retry':
    case 'signaled':
    case 'pulled':
    case 'pullFailed':
    case 'lagRetry':
    case 'visible':
    case 'hidden':
    case 'online':
    case 'tick':
    case 'frame':
    case 'heartbeatDue':
    case 'framed':
    case 'postDeleted':
    case 'reread':
    case 'rereadGone':
    case 'rereadFailed':
    case 'rereadRetry':
    case 'terminateRequested':
    case 'teardownDue':
      return state;
    default: {
      const _exhaustive: never = event;
      return _exhaustive;
    }
  }
};

export const transition = <S, F = never>(state: StreamState<S, F>, event: StreamEvent<S, F>): StreamState<S, F> => {
  const { life } = state;
  switch (life.kind) {
    case 'running':
    case 'terminating':
      return onLive(state, event);
    case 'terminated':
      return onTerminated(state, life.release, event);
    default: {
      const _exhaustive: never = life;
      return _exhaustive;
    }
  }
};

const heartbeatFx = <S, F>(socket: S, heartbeat: Heartbeat): readonly StreamEffect<S, F>[] => {
  if (heartbeat.timer === 'started') return [];
  switch (heartbeat.kind) {
    case 'quiet':
      return [{ kind: 'scheduleHeartbeat', socket, seq: heartbeat.seq, delayMs: HEARTBEAT_IDLE_MS }];
    case 'pinging':
      return [
        { kind: 'sendPing', socket },
        { kind: 'scheduleHeartbeat', socket, seq: heartbeat.seq, delayMs: HEARTBEAT_TIMEOUT_MS },
      ];
    default: {
      const _exhaustive: never = heartbeat;
      return _exhaustive;
    }
  }
};

const phaseFx = <S, F>(phase: StreamPhase<S>): readonly StreamEffect<S, F>[] => {
  switch (phase.kind) {
    case 'connecting':
      return phase.dial.kind === 'requested' ? [{ kind: 'connect' }] : [];
    case 'backoff':
      return phase.timer === 'requested' ? [{ kind: 'scheduleRetry', delayMs: phase.delayMs }] : [];
    case 'open':
      return heartbeatFx(phase.socket, phase.heartbeat);
    case 'hidden':
      return [];
    default: {
      const _exhaustive: never = phase;
      return _exhaustive;
    }
  }
};

const pullFx = <S, F>(state: State<S, F>): readonly StreamEffect<S, F>[] => {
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

const rereadFx = <S, F>(reread: Reread): readonly StreamEffect<S, F>[] => {
  const { step } = reread;
  switch (step.kind) {
    case 'requested':
      return [{ kind: 'rereadPost', no: reread.no }];
    case 'waiting':
      return step.timer === 'requested' ? [{ kind: 'scheduleRereadRetry', no: reread.no, delayMs: step.delayMs }] : [];
    case 'inflight':
      return [];
    default: {
      const _exhaustive: never = step;
      return _exhaustive;
    }
  }
};

/** Close discarded sockets first, then the connection, the tick, board frames, the pull, re-reads, the teardown. */
const liveFx = <S, F>(state: State<S, F>): readonly StreamEffect<S, F>[] => [
  ...state.discard.map((socket): StreamEffect<S, F> => ({ kind: 'closeSocket', socket })),
  ...phaseFx<S, F>(state.phase),
  ...(state.ticker.timer === 'requested' ? [{ kind: 'scheduleTick', seq: state.ticker.seq, delayMs: PERIODIC_PULL_MS } as const] : []),
  ...state.frames.map((frame): StreamEffect<S, F> => ({ kind: 'applyFrame', frame })),
  ...pullFx(state),
  ...state.rereads.flatMap((reread) => rereadFx<S, F>(reread)),
  ...(state.life.kind === 'terminating' && state.life.timer === 'requested' ? [{ kind: 'scheduleTeardown' } as const] : []),
];

export const fx = <S, F = never>(state: StreamState<S, F>): readonly StreamEffect<S, F>[] => {
  const { life } = state;
  switch (life.kind) {
    case 'running':
    case 'terminating':
      return liveFx(state);
    case 'terminated':
      return life.release === 'requested' ? [{ kind: 'release' }] : [];
    default: {
      const _exhaustive: never = life;
      return _exhaustive;
    }
  }
};
