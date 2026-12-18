import { describe, expect, it, vi } from 'vitest';
import { createReleasables } from './releasables';

type Sock = { readonly close: () => void };
const sock = (): Sock => ({ close: vi.fn<() => void>() });

/** setTimer double: keeps the callbacks and the cancellers. */
const timers = () => {
  let runs: readonly (() => void)[] = [];
  const cancels = vi.fn<(index: number) => void>();
  const setTimer = (_ms: number, run: () => void) => {
    const index = runs.length;
    runs = [...runs, run];
    return () => cancels(index);
  };
  return { setTimer, fire: (index: number) => runs[index]?.(), cancels };
};

describe('createReleasables', () => {
  it('releaseAll on nothing is a no-op, twice', () => {
    const held = createReleasables<Sock>();

    expect(() => {
      held.releaseAll();
      held.releaseAll();
    }).not.toThrow();
  });

  it('forget releases only that socket, and releaseAll closes the rest once', () => {
    const held = createReleasables<Sock>();
    const [a, b] = [sock(), sock()];
    const [releaseA, releaseB] = [vi.fn<() => void>(), vi.fn<() => void>()];
    held.socket(a, releaseA);
    held.socket(b, releaseB);

    held.forget(a);
    expect(releaseA).toHaveBeenCalledOnce();
    expect(releaseB).not.toHaveBeenCalled();

    held.releaseAll();
    held.releaseAll();
    expect(releaseA).toHaveBeenCalledOnce();
    expect(releaseB).toHaveBeenCalledOnce();
    expect(a.close).not.toHaveBeenCalled();
    expect(b.close).toHaveBeenCalledOnce();
  });

  it('cancels only the timers that have not fired', () => {
    const held = createReleasables<Sock>();
    const clock = timers();
    const run = vi.fn<() => void>();
    held.timer(clock.setTimer, 10, run);
    held.timer(clock.setTimer, 20, run);

    clock.fire(0);
    held.releaseAll();

    expect(run).toHaveBeenCalledOnce();
    expect(clock.cancels.mock.calls).toEqual([[1]]);
  });

  it('keeps one ticker: starting it again cancels the previous one', () => {
    const held = createReleasables<Sock>();
    const clock = timers();
    held.ticker(clock.setTimer, 10, () => undefined);
    held.ticker(clock.setTimer, 10, () => undefined);
    expect(clock.cancels.mock.calls).toEqual([[0]]);

    held.releaseAll();
    expect(clock.cancels.mock.calls).toEqual([[0], [1]]);
  });

  it('aborts only the pulls still in flight', () => {
    const held = createReleasables<Sock>();
    const done = held.pull();
    const pending = held.pull();

    held.pullDone(done);
    held.releaseAll();

    expect([done.signal.aborted, pending.signal.aborted]).toEqual([false, true]);
  });
});
