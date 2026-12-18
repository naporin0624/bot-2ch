// Resources the stream driver acquires and must release (rules/idempotent-cleanup.md): socket listeners,
// timers, the periodic tick and in-flight pulls. Each list is a readonly array, emptied before it is released.

type SetTimer = (ms: number, run: () => void) => () => void;

export const createReleasables = <S extends { close(): void }>() => {
  let sockets: readonly { readonly socket: S; readonly release: () => void }[] = [];
  let timers: readonly (() => void)[] = [];
  let tick: readonly (() => void)[] = [];
  let pulls: readonly AbortController[] = [];
  let watch: readonly (() => void)[] = [];

  const stopTick = (): void => {
    const stopping = tick;
    tick = [];
    for (const stop of stopping) stop();
  };

  const stopWatch = (): void => {
    const stopping = watch;
    watch = [];
    for (const stop of stopping) stop();
  };

  return {
    socket: (socket: S, release: () => void): void => {
      sockets = [...sockets, { socket, release }];
    },
    /** Removes the driver's listeners from a socket (it is closed or being closed). */
    forget: (socket: S): void => {
      const releasing = sockets.filter((held) => held.socket === socket);
      sockets = sockets.filter((held) => held.socket !== socket);
      for (const held of releasing) held.release();
    },
    timer: (setTimer: SetTimer, ms: number, run: () => void): void => {
      const cancel = setTimer(ms, () => {
        timers = timers.filter((t) => t !== cancel);
        run();
      });
      timers = [...timers, cancel];
    },
    /** One periodic timer at a time: starting it again cancels the previous one. */
    ticker: (setTimer: SetTimer, ms: number, run: () => void): void => {
      stopTick();
      tick = [setTimer(ms, run)];
    },
    /** One liveness timer at a time (the heartbeat's idle or pong deadline): setting it cancels the previous one. */
    watch: (setTimer: SetTimer, ms: number, run: () => void): void => {
      stopWatch();
      watch = [setTimer(ms, run)];
    },
    stopWatch,
    pull: (): AbortController => {
      const controller = new AbortController();
      pulls = [...pulls, controller];
      return controller;
    },
    pullDone: (controller: AbortController): void => {
      pulls = pulls.filter((c) => c !== controller);
    },
    releaseAll: (): void => {
      const closing = sockets;
      const cancelling = timers;
      const aborting = pulls;
      sockets = [];
      timers = [];
      pulls = [];
      stopTick();
      stopWatch();
      for (const cancel of cancelling) cancel();
      for (const controller of aborting) controller.abort();
      for (const { socket, release } of closing) {
        release();
        socket.close();
      }
    },
  };
};
