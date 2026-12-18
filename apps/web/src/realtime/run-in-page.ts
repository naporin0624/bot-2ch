import type { StreamDriver, StreamSocket } from './stream-driver';

/** Browser timer for the driver. */
export const browserTimer = (ms: number, run: () => void): (() => void) => {
  const id = setTimeout(run, ms);
  return () => clearTimeout(id);
};

const pageVisibility = (): 'visible' | 'hidden' => (document.visibilityState === 'hidden' ? 'hidden' : 'visible');

/**
 * Starts a stream driver in the page: visibilitychange and online become events (the listeners only dispatch),
 * and a page opened in the background starts hidden (no dial until it is shown). Returns the cleanup.
 */
export const runInPage = <S extends StreamSocket>(driver: StreamDriver<S>): (() => void) => {
  const onVisibility = () => driver.dispatch({ kind: pageVisibility() });
  const onOnline = () => driver.dispatch({ kind: 'online' });
  document.addEventListener('visibilitychange', onVisibility);
  window.addEventListener('online', onOnline);
  if (pageVisibility() === 'hidden') driver.dispatch({ kind: 'hidden' });
  driver.start();
  return () => {
    document.removeEventListener('visibilitychange', onVisibility);
    window.removeEventListener('online', onOnline);
    driver.dispose();
  };
};
