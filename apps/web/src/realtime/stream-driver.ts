import { fx, initialStream, transition } from '@bot-2ch/domain/thread-stream';
import type { StreamEffect, StreamEvent, StreamState } from '@bot-2ch/domain/thread-stream';
import { decodeRoomMessage } from '../server/services/realtime/wire';
import type { BoardFrame, RoomMessage } from '../server/services/realtime/wire';
import { createReleasables } from './releasables';

// The long-lived driver of packages/domain/src/thread-stream.ts (headless, no React). dispatch(event) runs
// transition, takes fx(state), dispatches `issued`, then runs the effects in order; `connect` dispatches
// `dialed` with the new socket before it returns. All I/O (socket, timers, microtasks, jitter, pulls) is injected,
// and every timer, heartbeat and teardown decision is the automaton's: the driver keeps no state of its own.

type SocketListener = (event: { readonly data?: unknown }) => void;

/** The part of WebSocket the driver uses. */
export interface StreamSocket {
  addEventListener(type: 'open' | 'close' | 'message', listener: SocketListener): void;
  removeEventListener(type: 'open' | 'close' | 'message', listener: SocketListener): void;
  close(): void;
  send(data: string): void;
}

/** What one pull tells the automaton: the highest no it got (none when empty) and whether the page was cut. */
export type PullOutcome = { readonly lastNo?: number; readonly hasMore: boolean };

export type StreamDeps<S extends StreamSocket> = {
  /** The room's WebSocket URL; read when dialling (it needs `window.location`, which SSR has not). */
  readonly url: () => string;
  /** The last no the page already shows (the SSR loader's); 0 for a board. */
  readonly initialLastNo: number;
  readonly openSocket: (url: string) => S;
  /** Runs `run` after `ms`; returns a canceller. */
  readonly setTimer: (ms: number, run: () => void) => () => void;
  /** Runs `run` once the current task is done (queueMicrotask): the StrictMode teardown. */
  readonly defer: (run: () => void) => void;
  /** A sample from [0, 1) for full jitter. */
  readonly jitter: () => number;
  readonly pull: (afterNo: number, signal: AbortSignal) => Promise<PullOutcome>;
  /** Writes a board frame (row metadata) into the cache. */
  readonly applyFrame: (frame: BoardFrame) => void;
  /** Reads post `no` again (a moderator deleted it) and writes it into the cache. */
  readonly reread: (no: number, signal: AbortSignal) => Promise<void>;
};

type State<S> = StreamState<S, BoardFrame>;
type Event<S> = StreamEvent<S, BoardFrame>;

/** The event a request ends with: `done` with its value, or `failed` (the automaton backs off). */
const settle = async <T, E>(pending: Promise<T>, done: (value: T) => E, failed: () => E): Promise<E> => {
  try {
    return done(await pending);
  } catch {
    return failed();
  }
};

/** Attaches the driver's listeners to a socket; returns their remover. */
const listen = (socket: StreamSocket, handlers: { readonly open: SocketListener; readonly close: SocketListener; readonly message: SocketListener }): (() => void) => {
  socket.addEventListener('open', handlers.open);
  socket.addEventListener('close', handlers.close);
  socket.addEventListener('message', handlers.message);
  return () => {
    socket.removeEventListener('open', handlers.open);
    socket.removeEventListener('close', handlers.close);
    socket.removeEventListener('message', handlers.message);
  };
};

/** The event a decoded room frame stands for. */
const eventOf = <S>(message: RoomMessage): Event<S> => {
  switch (message.type) {
    case 'posted':
      return { kind: 'signaled', lastNo: message.lastNo };
    case 'deleted':
      return { kind: 'postDeleted', no: message.no };
    case 'threads':
      return { kind: 'framed', frame: message };
    default: {
      const _exhaustive: never = message;
      return _exhaustive;
    }
  }
};

export const createStreamDriver = <S extends StreamSocket>(deps: StreamDeps<S>) => {
  let state: State<S> = initialStream<S, BoardFrame>(deps.initialLastNo);
  const held = createReleasables<S>();

  const later = (ms: number, event: () => Event<S>): void => held.timer(deps.setTimer, ms, () => dispatch(event()));

  const connect = (): void => {
    const socket = deps.openSocket(deps.url());
    const release = listen(socket, {
      open: () => dispatch({ kind: 'opened', socket }),
      close: () => {
        held.forget(socket);
        dispatch({ kind: 'dropped', socket, jitter: deps.jitter() });
      },
      message: (event) => {
        dispatch({ kind: 'frame', socket });
        const message = decodeRoomMessage(event.data);
        if (message !== undefined) dispatch(eventOf<S>(message));
      },
    });
    held.socket(socket, release);
    dispatch({ kind: 'dialed', socket });
  };

  /** Runs one request; its result is dropped once the driver released it (a restarted stream must not see it). */
  const request = async <T>(send: (signal: AbortSignal) => Promise<T>, done: (value: T) => Event<S>, failed: () => Event<S>): Promise<void> => {
    const controller = held.pull();
    const event = await settle(send(controller.signal), done, failed);
    held.pullDone(controller);
    if (controller.signal.aborted) return;
    dispatch(event);
  };

  const pull = async (afterNo: number): Promise<void> =>
    request(
      async (signal) => deps.pull(afterNo, signal),
      (outcome) => ({ kind: 'pulled', ...outcome, jitter: deps.jitter() }),
      () => ({ kind: 'pullFailed', jitter: deps.jitter() }),
    );

  const reread = async (no: number): Promise<void> =>
    request(
      async (signal) => deps.reread(no, signal),
      () => ({ kind: 'reread', no }),
      () => ({ kind: 'rereadFailed', no, jitter: deps.jitter() }),
    );

  // oxlint-disable-next-line complexity -- one case per effect kind, each a single call
  const run = (effect: StreamEffect<S, BoardFrame>): void => {
    switch (effect.kind) {
      case 'closeSocket':
        held.forget(effect.socket);
        effect.socket.close();
        return;
      case 'connect':
        connect();
        return;
      case 'scheduleRetry':
        later(effect.delayMs, () => ({ kind: 'retry' }));
        return;
      case 'sendPing':
        effect.socket.send('ping');
        return;
      case 'scheduleHeartbeat':
        later(effect.delayMs, () => ({ kind: 'heartbeatDue', socket: effect.socket, seq: effect.seq, jitter: deps.jitter() }));
        return;
      case 'scheduleTick':
        later(effect.delayMs, () => ({ kind: 'tick', seq: effect.seq }));
        return;
      case 'applyFrame':
        deps.applyFrame(effect.frame);
        return;
      case 'pull':
        void pull(effect.afterNo);
        return;
      case 'schedulePullRetry':
        later(effect.delayMs, () => ({ kind: 'lagRetry' }));
        return;
      case 'rereadPost':
        void reread(effect.no);
        return;
      case 'scheduleRereadRetry':
        later(effect.delayMs, () => ({ kind: 'rereadRetry', no: effect.no }));
        return;
      case 'scheduleTeardown':
        deps.defer(() => dispatch({ kind: 'teardownDue' }));
        return;
      case 'release':
        held.releaseAll();
        return;
      default: {
        const _exhaustive: never = effect;
        return _exhaustive;
      }
    }
  };

  /** fx of the current state, acknowledged with `issued` before any of them runs. */
  const issue = (): void => {
    const effects = fx(state);
    state = transition(state, { kind: 'issued' });
    for (const effect of effects) run(effect);
  };

  const dispatch = (event: Event<S>): void => {
    state = transition(state, event);
    issue();
  };

  return {
    /** Runs what the automaton asks for (the first dial and tick); calling it again asks for nothing new. */
    start: issue,
    dispatch,
    /** The effect cleanup: a teardown in a microtask, unless the next mount cancels it (StrictMode). */
    terminate: (): void => dispatch({ kind: 'terminateRequested' }),
    /** The next mount: keep the socket of a pending teardown, or start over after one (hidden: without dialling). */
    cancelTerminate: (visibility: 'visible' | 'hidden'): void => dispatch({ kind: 'terminateCancelled', visibility }),
    /** Releases sockets, timers and pulls now; results that arrive later are dropped. */
    dispose: (): void => {
      dispatch({ kind: 'terminateRequested' });
      dispatch({ kind: 'teardownDue' });
    },
    getState: (): State<S> => state,
  };
};

export type StreamDriver<S extends StreamSocket> = ReturnType<typeof createStreamDriver<S>>;
