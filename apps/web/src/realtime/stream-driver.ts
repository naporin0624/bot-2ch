import { PERIODIC_PULL_MS, fx, initialStream, transition } from '@bot-2ch/domain/thread-stream';
import type { StreamEffect, StreamEvent, StreamState } from '@bot-2ch/domain/thread-stream';
import { decodeRoomMessage } from '../server/services/realtime/wire';
import type { BoardFrame, RoomMessage } from '../server/services/realtime/wire';
import { createReleasables } from './releasables';

// The long-lived driver of packages/domain/src/thread-stream.ts (headless, no React). dispatch(event) runs
// transition, takes fx(state), dispatches `issued`, then runs the effects in order; `connect` dispatches
// `dialed` with the new socket before it returns. All I/O (socket, timers, jitter, pull) is injected.

type SocketListener = (event: { readonly data?: unknown }) => void;

/** The part of WebSocket the driver uses. */
export interface StreamSocket {
  addEventListener(type: 'open' | 'close' | 'message', listener: SocketListener): void;
  removeEventListener(type: 'open' | 'close' | 'message', listener: SocketListener): void;
  close(): void;
  send(data: string): void;
}

/** Quiet time on an open socket before the driver pings; the room answers `pong` without waking (auto-response). */
export const HEARTBEAT_IDLE_MS = 30_000;
/** How long a ping may go unanswered before the socket counts as half-open and is redialled. */
export const HEARTBEAT_TIMEOUT_MS = 10_000;

/** What one pull tells the automaton: the highest no it got (none when empty) and whether the page was cut. */
export type PullOutcome = { readonly lastNo?: number; readonly hasMore: boolean };

export type StreamDeps<S extends StreamSocket> = {
  readonly url: string;
  /** The last no the page already shows (the SSR loader's); 0 for a board. */
  readonly initialLastNo: number;
  readonly openSocket: (url: string) => S;
  /** Runs `run` after `ms`; returns a canceller. */
  readonly setTimer: (ms: number, run: () => void) => () => void;
  /** A sample from [0, 1) for full jitter. */
  readonly jitter: () => number;
  readonly pull: (afterNo: number, signal: AbortSignal) => Promise<PullOutcome>;
};

/** Board frames carry row metadata; subscribers write them into the cache. */
export type StreamListener = (frame: BoardFrame) => void;

/** A pull's outcome, or undefined when it failed (the automaton backs off). */
const settle = async (pending: Promise<PullOutcome>): Promise<PullOutcome | undefined> => {
  try {
    return await pending;
  } catch {
    return undefined;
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

export const createStreamDriver = <S extends StreamSocket>(deps: StreamDeps<S>) => {
  let state: StreamState<S> = initialStream<S>(deps.initialLastNo);
  let listeners: readonly StreamListener[] = [];
  const held = createReleasables<S>();

  const later = (ms: number, event: StreamEvent<S>): void => held.timer(deps.setTimer, ms, () => dispatch(event));

  /** The 45 s periodic pull; every signal restarts it (design spec §2.3). */
  const restartTick = (): void =>
    held.ticker(deps.setTimer, PERIODIC_PULL_MS, () => {
      restartTick();
      dispatch({ kind: 'tick' });
    });

  const onMessage = (message: RoomMessage): void => {
    restartTick();
    switch (message.type) {
      case 'posted':
        dispatch({ kind: 'signaled', lastNo: message.lastNo });
        return;
      case 'threads':
        for (const listener of listeners) listener(message);
        return;
      default: {
        const _exhaustive: never = message;
        return _exhaustive;
      }
    }
  };

  const drop = (socket: S): void => {
    held.stopWatch();
    held.forget(socket);
    dispatch({ kind: 'dropped', socket, jitter: deps.jitter() });
  };

  /** Any frame proves the socket alive: wait HEARTBEAT_IDLE_MS, ping, and drop it if nothing answers in time. */
  const alive = (socket: S): void =>
    held.watch(deps.setTimer, HEARTBEAT_IDLE_MS, () => {
      socket.send('ping');
      held.watch(deps.setTimer, HEARTBEAT_TIMEOUT_MS, () => {
        socket.close();
        drop(socket);
      });
    });

  const connect = (): void => {
    const socket = deps.openSocket(deps.url);
    const release = listen(socket, {
      open: () => {
        alive(socket);
        dispatch({ kind: 'opened', socket });
      },
      close: () => drop(socket),
      message: (event) => {
        alive(socket);
        const message = decodeRoomMessage(event.data);
        if (message !== undefined) onMessage(message);
      },
    });
    held.socket(socket, release);
    dispatch({ kind: 'dialed', socket });
  };

  const pull = async (afterNo: number): Promise<void> => {
    const controller = held.pull();
    const outcome = await settle(deps.pull(afterNo, controller.signal));
    held.pullDone(controller);
    if (controller.signal.aborted) return;
    dispatch(outcome === undefined ? { kind: 'pullFailed', jitter: deps.jitter() } : { kind: 'pulled', ...outcome, jitter: deps.jitter() });
  };

  const run = (effect: StreamEffect<S>): void => {
    switch (effect.kind) {
      case 'closeSocket':
        held.stopWatch();
        held.forget(effect.socket);
        effect.socket.close();
        return;
      case 'connect':
        connect();
        return;
      case 'scheduleRetry':
        later(effect.delayMs, { kind: 'retry' });
        return;
      case 'pull':
        void pull(effect.afterNo);
        return;
      case 'schedulePullRetry':
        later(effect.delayMs, { kind: 'lagRetry' });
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

  const dispatch = (event: StreamEvent<S>): void => {
    state = transition(state, event);
    issue();
  };

  return {
    /** Dials the initial connection and starts the periodic pull. */
    start: (): void => {
      restartTick();
      issue();
    },
    dispatch,
    subscribe: (listener: StreamListener): (() => void) => {
      listeners = [...listeners, listener];
      return () => {
        listeners = listeners.filter((l) => l !== listener);
      };
    },
    /** Releases sockets, timers and pulls; results that arrive later are dropped. */
    dispose: (): void => held.releaseAll(),
    getState: (): StreamState<S> => state,
  };
};

export type StreamDriver<S extends StreamSocket> = ReturnType<typeof createStreamDriver<S>>;
