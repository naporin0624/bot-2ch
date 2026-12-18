// Resources the stream driver acquires and must release (rules/idempotent-cleanup.md): socket listeners,
// timers and in-flight requests. Each list is a readonly array, emptied before it is released. Which timer still
// counts is the automaton's business (its seq); this only makes sure none outlives the driver.

type SetTimer = (ms: number, run: () => void) => () => void;

export const createReleasables = <S extends { close(): void }>() => {
  let sockets: readonly { readonly socket: S; readonly release: () => void }[] = [];
  let timers: readonly (() => void)[] = [];
  let pulls: readonly AbortController[] = [];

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
      for (const cancel of cancelling) cancel();
      for (const controller of aborting) controller.abort();
      for (const { socket, release } of closing) {
        release();
        socket.close();
      }
    },
  };
};

export type Releasables<S extends { close(): void }> = ReturnType<typeof createReleasables<S>>;
