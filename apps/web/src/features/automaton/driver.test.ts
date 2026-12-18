import { describe, expect, it, vi } from 'vitest';
import { createDriver } from './driver';

// A toy machine: `go` requests a fetch, `issued` marks it started, `done` finishes.
type State = 'idle' | 'requested' | 'started' | 'done';
type Event = 'go' | 'issued' | 'done';
type Effect = 'fetch';

const transition = (state: State, event: Event): State => {
  if (event === 'go') return 'requested';
  if (event === 'issued') return state === 'requested' ? 'started' : state;
  return 'done';
};
const fx = (state: State): readonly Effect[] => (state === 'requested' ? ['fetch'] : []);

describe('createDriver', () => {
  it('starts from the initial state', () => {
    expect(createDriver<State, Event, Effect>('idle', { transition, fx, issued: 'issued', run: () => undefined }).getState()).toBe('idle');
  });

  it('acknowledges, notifies, then runs the effects in that order', () => {
    const log: string[] = [];
    const driver = createDriver<State, Event, Effect>('idle', {
      transition,
      fx,
      issued: 'issued',
      run: (effect) => log.push(`run ${effect} in ${driver.getState()}`),
    });
    driver.subscribe(() => log.push(`notify ${driver.getState()}`));
    driver.dispatch('go');
    expect(log).toEqual(['notify started', 'run fetch in started']);
  });

  it('does not acknowledge a step without effects', () => {
    const issued = vi.fn<(state: State, event: Event) => State>(transition);
    const driver = createDriver<State, Event, Effect>('requested', { transition: issued, fx, issued: 'issued', run: () => undefined });
    driver.dispatch('done');
    expect(issued.mock.calls).toEqual([['requested', 'done']]);
    expect(driver.getState()).toBe('done');
  });

  it('lets effects dispatch results and stops notifying after unsubscribe', () => {
    const listener = vi.fn<() => void>();
    const driver = createDriver<State, Event, Effect>('idle', { transition, fx, issued: 'issued', run: (_effect, dispatch) => dispatch('done') });
    const unsubscribe = driver.subscribe(listener);
    driver.dispatch('go');
    expect(driver.getState()).toBe('done');
    expect(listener).toHaveBeenCalledTimes(2);
    unsubscribe();
    driver.dispatch('done');
    expect(listener).toHaveBeenCalledTimes(2);
  });
});
