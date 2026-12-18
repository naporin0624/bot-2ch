// @vitest-environment jsdom
import type { StreamEvent } from '@bot-2ch/domain/thread-stream';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { BoardFrame } from '../server/services/realtime/wire';
import { browserDefer, browserTimer, runInPage } from './run-in-page';
import type { StreamDriver } from './stream-driver';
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
    cancelTerminate: () => step('cancelTerminate'),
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

    expect(steps()).toEqual(['cancelTerminate', 'start', 'terminate']);
  });

  it('starts a background page hidden, so it does not dial', () => {
    setVisibility('hidden');
    const { driver, steps } = fakeDriver();

    runInPage(driver);

    expect(steps()).toEqual(['cancelTerminate', 'hidden', 'start']);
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

    expect(steps()).toEqual(['cancelTerminate', 'start', 'hidden', 'visible', 'online', 'terminate']);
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
