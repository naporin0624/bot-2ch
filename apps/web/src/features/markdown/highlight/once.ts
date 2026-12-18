// A value made on first use and kept: an isolate's (or page's) single Shiki highlighter, built only when a
// thread is rendered. The slot is a two-state automaton; `once` is its driver.

export type OnceState<T> = { readonly kind: 'empty' } | { readonly kind: 'ready'; readonly value: T };

export type OnceEvent<T> = { readonly kind: 'created'; readonly value: T };

export type OnceEffect = { readonly kind: 'create' };

/** A second value is ignored: the slot keeps the first. */
const keepFirst = <T>(state: OnceState<T>, event: OnceEvent<T>): OnceState<T> => {
  switch (event.kind) {
    case 'created':
      return state;
    default: {
      const _exhaustive: never = event.kind;
      return _exhaustive;
    }
  }
};

const fill = <T>(event: OnceEvent<T>): OnceState<T> => {
  switch (event.kind) {
    case 'created':
      return { kind: 'ready', value: event.value };
    default: {
      const _exhaustive: never = event.kind;
      return _exhaustive;
    }
  }
};

export const transition = <T>(state: OnceState<T>, event: OnceEvent<T>): OnceState<T> => {
  switch (state.kind) {
    case 'empty':
      return fill(event);
    case 'ready':
      return keepFirst(state, event);
    default: {
      const _exhaustive: never = state;
      return _exhaustive;
    }
  }
};

const CREATE: readonly OnceEffect[] = [{ kind: 'create' }];
const NONE: readonly OnceEffect[] = [];

export const fx = <T>(state: OnceState<T>): readonly OnceEffect[] => {
  switch (state.kind) {
    case 'empty':
      return CREATE;
    case 'ready':
      return NONE;
    default: {
      const _exhaustive: never = state;
      return _exhaustive;
    }
  }
};

export class OnceNotCreatedError extends Error {
  override readonly name = 'OnceNotCreatedError';
}

/** fx(empty) always creates, so the driver never reads an empty slot. */
export const valueOf = <T>(state: OnceState<T>): T => {
  switch (state.kind) {
    case 'ready':
      return state.value;
    case 'empty':
      throw new OnceNotCreatedError('the once slot was read before its value was created');
    default: {
      const _exhaustive: never = state;
      return _exhaustive;
    }
  }
};

export const once = <T>(create: () => T): (() => T) => {
  let state: OnceState<T> = { kind: 'empty' };
  return () => {
    for (const effect of fx(state)) {
      switch (effect.kind) {
        case 'create':
          state = transition(state, { kind: 'created', value: create() });
          break;
        default: {
          const _exhaustive: never = effect.kind;
          return _exhaustive;
        }
      }
    }
    return valueOf(state);
  };
};
