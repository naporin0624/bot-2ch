// The one impure part of a UI automaton (state-machines.md): dispatch = transition, effects = fx(state), then
// the `issued` acknowledgement (so a one-shot effect is not produced again), notify subscribers, run the effects.
// Same order as the thread-stream driver. React reads it with useSyncExternalStore.

export type Machine<S, E, F> = {
  readonly transition: (state: S, event: E) => S;
  readonly fx: (state: S) => readonly F[];
  /** Dispatched after a step that produced effects, before they run. */
  readonly issued: E;
  /** Runs one effect; results come back as events through `dispatch`. */
  readonly run: (effect: F, dispatch: (event: E) => void) => void;
};

export type Driver<S, E> = {
  readonly getState: () => S;
  readonly subscribe: (listener: () => void) => () => void;
  readonly dispatch: (event: E) => void;
};

export const createDriver = <S, E, F>(initial: S, machine: Machine<S, E, F>): Driver<S, E> => {
  let state = initial;
  const listeners = new Set<() => void>();

  const dispatch = (event: E): void => {
    const next = machine.transition(state, event);
    const effects = machine.fx(next);
    state = effects.length === 0 ? next : machine.transition(next, machine.issued);
    for (const listener of listeners) listener();
    for (const effect of effects) machine.run(effect, dispatch);
  };

  const subscribe = (listener: () => void): (() => void) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  };

  return { getState: () => state, subscribe, dispatch };
};
