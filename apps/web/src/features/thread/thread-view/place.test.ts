// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPlace } from './place';

// A fake layout: items stacked from `starts`, the window scrolled by whole pixels (as browsers do).

type Item = { readonly element: HTMLElement; start: number; readonly height: number };

let scrollY = 0;
let items: readonly Item[] = [];
const scrollBy = vi.fn<(options: ScrollToOptions) => void>((options) => {
  scrollY += Math.trunc(options.top ?? 0);
});

const item = (start: number, height: number): Item => {
  const element = document.createElement('li');
  const entry: Item = { element, start, height };
  vi.spyOn(element, 'getBoundingClientRect').mockImplementation(() => DOMRect.fromRect({ x: 0, y: entry.start - scrollY, width: 100, height: entry.height }));
  return entry;
};

/** A list of `count` items 100px tall, connected to the document. */
const layout = (count: number): HTMLOListElement => {
  const list = document.createElement('ol');
  items = Array.from({ length: count }, (_, index) => item(index * 100, 100));
  for (const entry of items) list.appendChild(entry.element);
  document.body.appendChild(list);
  return list;
};

/** Everything from item `from` on moves down by `by` (a change above them). */
const shiftFrom = (from: number, by: number): void => {
  for (const entry of items.slice(from)) entry.start += by;
};

beforeEach(() => {
  scrollY = 0;
  vi.spyOn(window, 'scrollY', 'get').mockImplementation(() => scrollY);
  vi.stubGlobal('scrollBy', scrollBy);
  window.scrollBy = scrollBy as typeof window.scrollBy;
});

afterEach(() => {
  vi.restoreAllMocks();
  scrollBy.mockClear();
  document.body.replaceChildren();
});

describe('createPlace', () => {
  it.each([
    [0, 0],
    [150, 1],
    [199, 1],
    [200, 2],
    [950, 9],
    [3, 0],
  ])('at scrollY %d remembers item %d and scrolls it back after a change above', (y, index) => {
    const list = layout(10);
    scrollY = y;
    const place = createPlace({ current: list });
    place.remember();

    shiftFrom(0, 40);
    shiftFrom(index + 1, 1000);

    expect(place.hold(0)).toBe(0);
    expect(scrollBy).toHaveBeenCalledExactlyOnceWith({ top: 40, behavior: 'instant' });
    expect(scrollY).toBe(y + 40);
  });

  it('follows a shrink as well as a growth', () => {
    const place = createPlace({ current: layout(10) });
    scrollY = 500;
    place.remember();

    shiftFrom(0, -60);

    expect(place.hold(0)).toBe(0);
    expect(scrollY).toBe(440);
  });

  it('returns the sub-pixel the window could not take, and the next hold takes it', () => {
    const place = createPlace({ current: layout(10) });
    scrollY = 500;
    place.remember();

    shiftFrom(0, 10.5);
    const left = place.hold(0);
    shiftFrom(0, 10.5);

    expect(left).toBe(0.5);
    expect(place.hold(left)).toBe(0);
    expect(scrollY).toBe(521);
  });

  it('holds from where the last hold left the post', () => {
    const place = createPlace({ current: layout(10) });
    scrollY = 300;
    place.remember();
    shiftFrom(0, 20);
    place.hold(0);

    shiftFrom(0, 30);

    expect(place.hold(0)).toBe(0);
    expect(scrollY).toBe(350);
  });

  it('does not move before anything was remembered, and remembers then', () => {
    const place = createPlace({ current: layout(10) });
    scrollY = 300;

    expect(place.hold(0.25)).toBe(0.25);
    shiftFrom(0, 30);

    expect(scrollBy).not.toHaveBeenCalled();
    expect(place.hold(0)).toBe(0);
    expect(scrollY).toBe(330);
  });

  it('does not move when the remembered post left the document', () => {
    const list = layout(10);
    const place = createPlace({ current: list });
    scrollY = 300;
    place.remember();

    items[3]?.element.remove();

    expect(place.hold(0.25)).toBe(0.25);
    expect(scrollBy).not.toHaveBeenCalled();
  });

  it.each([
    ['no list', null],
    ['an empty list', 'empty'],
    ['every item above the viewport', 'above'],
  ] as const)('remembers nothing with %s', (_case, kind) => {
    const list = kind === null ? null : layout(kind === 'empty' ? 0 : 3);
    scrollY = 5000;
    const place = createPlace({ current: list });
    place.remember();

    expect(place.hold(0.5)).toBe(0.5);
    expect(scrollBy).not.toHaveBeenCalled();
  });
});
