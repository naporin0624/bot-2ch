// @vitest-environment jsdom
import type { StreamEvent } from '@bot-2ch/domain/thread-stream';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { browserTimer, runInPage } from './run-in-page';
import type { StreamDriver } from './stream-driver';
import type { FakeSocket } from './fake-socket.fixture';

const fakeDriver = () => {
  let steps: readonly string[] = [];
  const driver = {
    start: () => {
      steps = [...steps, 'start'];
    },
    dispatch: (event: StreamEvent<FakeSocket>) => {
      steps = [...steps, event.kind];
    },
    dispose: () => {
      steps = [...steps, 'dispose'];
    },
    subscribe: () => () => undefined,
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
  it('starts a visible page at once', () => {
    const { driver, steps } = fakeDriver();

    runInPage(driver)();

    expect(steps()).toEqual(['start', 'dispose']);
  });

  it('starts a background page hidden, so it does not dial', () => {
    setVisibility('hidden');
    const { driver, steps } = fakeDriver();

    runInPage(driver);

    expect(steps()).toEqual(['hidden', 'start']);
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

    expect(steps()).toEqual(['start', 'hidden', 'visible', 'online', 'dispose']);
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
