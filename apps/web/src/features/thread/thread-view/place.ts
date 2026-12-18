import type { RefObject } from 'react';

// The reader's place: the first post whose bottom is below the viewport top, and where its top was. A hold scrolls
// by how far that post moved since (new posts, a post above replaced or resized), so one mechanism covers them all.

type Mark = { readonly element: Element; readonly top: number };

export type Place = {
  /** Remembers the post at the viewport top now (each scroll event, after each hold). */
  readonly remember: () => void;
  /** Scrolls the remembered post back to where it was, plus `residual`; returns what the window could not take. */
  readonly hold: (residual: number) => number;
};

/** The first item whose bottom is below the viewport top (items are in layout order, so bisect). */
const firstVisible = (items: HTMLCollection): Element | undefined => {
  const search = (low: number, high: number): number => {
    if (low >= high) return low;
    const middle = Math.floor((low + high) / 2);
    return (items[middle]?.getBoundingClientRect().bottom ?? 0) > 0 ? search(low, middle) : search(middle + 1, high);
  };
  return items[search(0, items.length)];
};

export const createPlace = (list: RefObject<HTMLOListElement | null>): Place => {
  let mark: Mark | undefined;

  const remember = (): void => {
    const element = list.current === null ? undefined : firstVisible(list.current.children);
    mark = element === undefined ? undefined : { element, top: element.getBoundingClientRect().top };
  };

  const hold = (residual: number): number => {
    if (mark === undefined || !mark.element.isConnected) {
      remember();
      return residual;
    }
    const wanted = mark.element.getBoundingClientRect().top - mark.top + residual;
    const before = window.scrollY;
    window.scrollBy({ top: wanted, behavior: 'instant' });
    const left = wanted - (window.scrollY - before);
    remember();
    return left;
  };

  return { remember, hold };
};
