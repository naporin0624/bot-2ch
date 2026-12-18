import type { StreamDriver, StreamSocket } from './stream-driver';

/** Browser timer for the driver. */
export const browserTimer = (ms: number, run: () => void): (() => void) => {
  const id = setTimeout(run, ms);
  return () => clearTimeout(id);
};

/** Browser microtask for the driver's StrictMode teardown. */
export const browserDefer = (run: () => void): void => queueMicrotask(run);

const pageVisibility = (): 'visible' | 'hidden' => (document.visibilityState === 'hidden' ? 'hidden' : 'visible');

/**
 * Runs a stream driver while an effect is mounted: visibilitychange and online become events (the listeners only
 * dispatch), and a page opened in the background starts hidden (no dial until it is shown). The cleanup asks for
 * a deferred teardown, so StrictMode's unmount / mount keeps the socket (the automaton decides, not this code).
 */
export const runInPage = <S extends StreamSocket>(driver: StreamDriver<S>): (() => void) => {
  const onVisibility = () => driver.dispatch({ kind: pageVisibility() });
  const onOnline = () => driver.dispatch({ kind: 'online' });
  // Hidden first: a fresh driver's requested dial is dropped before any dispatch runs fx.
  const visibility = pageVisibility();
  if (visibility === 'hidden') driver.dispatch({ kind: 'hidden' });
  driver.cancelTerminate(visibility);
  document.addEventListener('visibilitychange', onVisibility);
  window.addEventListener('online', onOnline);
  driver.start();
  return () => {
    document.removeEventListener('visibilitychange', onVisibility);
    window.removeEventListener('online', onOnline);
    driver.terminate();
  };
};
