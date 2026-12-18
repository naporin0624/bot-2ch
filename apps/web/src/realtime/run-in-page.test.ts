// @vitest-environment jsdom
import type { StreamEvent } from '@bot-2ch/domain/thread-stream';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { BoardFrame } from '../server/services/realtime/wire';
import { browserDefer, browserTimer, runInPage } from './run-in-page';
import { createStreamDriver } from './stream-driver';
import type { StreamDriver } from './stream-driver';
import { socketFactory } from './fake-socket.fixture';
import type { FakeSocket } from './fake-socket.fixture';

const fakeDriver = () => {
  let steps: readonly string[] = [];
  const step = (name: string) => {
    steps = [...steps, name];
  };
  const driver = {
    start: () => step('start'),
    dispatch: (event: StreamEvent<FakeSocket, BoardFrame>) => step(event.kind),
    terminate: () => step('terminate'),
    cancelTerminate: (visibility: 'visible' | 'hidden') => step(`cancelTerminate ${visibility}`),
    dispose: () => step('dispose'),
    getState: () => {
      throw new Error('not used');
    },
  } satisfies StreamDriver<FakeSocket>;
  return { driver, steps: () => steps };
};

const setVisibility = (value: DocumentVisibilityState) => vi.spyOn(document, 'visibilityState', 'get').mockReturnValue(value);

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('runInPage', () => {
  it('cancels a pending teardown, starts a visible page at once, and asks for a deferred teardown on cleanup', () => {
    const { driver, steps } = fakeDriver();

    runInPage(driver)();

    expect(steps()).toEqual(['cancelTerminate visible', 'start', 'terminate']);
  });

  it('starts a background page hidden, so it does not dial', () => {
    setVisibility('hidden');
    const { driver, steps } = fakeDriver();

    runInPage(driver);

    expect(steps()).toEqual(['hidden', 'cancelTerminate hidden', 'start']);
  });

  it('turns visibilitychange and online into events until cleaned up', () => {
    const { driver, steps } = fakeDriver();
    const stop = runInPage(driver);

    const visibility = setVisibility('hidden');
    document.dispatchEvent(new Event('visibilitychange'));
    visibility.mockReturnValue('visible');
    document.dispatchEvent(new Event('visibilitychange'));
    window.dispatchEvent(new Event('online'));
    stop();
    document.dispatchEvent(new Event('visibilitychange'));
    window.dispatchEvent(new Event('online'));

    expect(steps()).toEqual(['cancelTerminate visible', 'start', 'hidden', 'visible', 'online', 'terminate']);
  });
});

describe('runInPage with the real driver', () => {
  const real = () => {
    const { openSocket, sockets } = socketFactory();
    let microtasks: readonly (() => void)[] = [];
    const driver = createStreamDriver<FakeSocket>({
      url: () => 'wss://bbs.example/ws/threads/x',
      initialLastNo: 0,
      openSocket,
      setTimer: () => () => undefined,
      defer: (run) => {
        microtasks = [...microtasks, run];
      },
      jitter: () => 0,
      pull: async () => ({ hasMore: false }),
      applyFrame: () => undefined,
      reread: async () => 'updated' as const,
    });
    const drain = () => {
      const running = microtasks;
      microtasks = [];
      for (const run of running) run();
    };
    return { driver, sockets, drain };
  };

  it('never dials from a background tab, on the first mount or after a teardown', () => {
    setVisibility('hidden');
    const { driver, sockets, drain } = real();

    runInPage(driver)();
    expect(sockets()).toEqual([]);
    drain();
    runInPage(driver);

    expect(sockets()).toEqual([]);
    expect(driver.getState().phase.kind).toBe('hidden');
  });

  it('dials once from a visible tab through mount / unmount / mount', () => {
    const { driver, sockets, drain } = real();

    runInPage(driver)();
    runInPage(driver);
    drain();

    expect(sockets().map((s) => s.closed)).toEqual([false]);
  });
});

describe('browserTimer', () => {
  it('runs after the delay unless cancelled', () => {
    vi.useFakeTimers();
    const ran = vi.fn<() => void>();
    const cancelled = vi.fn<() => void>();

    browserTimer(100, ran);
    browserTimer(100, cancelled)();
    vi.advanceTimersByTime(100);

    expect(ran).toHaveBeenCalledOnce();
    expect(cancelled).not.toHaveBeenCalled();
  });
});

describe('browserDefer', () => {
  it('runs after the current task, before any timer', async () => {
    let order: readonly string[] = [];
    browserDefer(() => {
      order = [...order, 'microtask'];
    });
    order = [...order, 'sync'];
    await Promise.resolve();

    expect(order).toEqual(['sync', 'microtask']);
  });
});
