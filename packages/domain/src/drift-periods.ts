export type Period = { readonly since: number; readonly until: number };

const DAY_MS = 86_400_000;
const WEEK_MS = 7 * DAY_MS;
/** A Monday, 00:00 in DISPLAY_TIME_ZONE, which has no summer time. */
const A_MONDAY = Date.parse('1970-01-05T00:00:00+09:00');

/** Later than `since`, earlier than `until`. */
const mondaysBetween = ({ since, until }: Period): readonly number[] => {
  const next = A_MONDAY + (Math.floor((since - A_MONDAY) / WEEK_MS) + 1) * WEEK_MS;
  return next < until ? [next, ...mondaysBetween({ since: next, until })] : [];
};

/** A split outside the window cuts at its start, which is no cut. */
const splitWithin = ({ since, until }: Period, split: number): number => (split < until ? Math.max(since, split) : since);

/** The weeks of the window, oldest first; the one that holds `split` is cut there. */
export const driftPeriodsOf = ({ split, ...window }: Period & { readonly split?: number | undefined }): readonly Period[] => {
  const starts = [...new Set([window.since, splitWithin(window, split ?? window.since), ...mondaysBetween(window)])].toSorted((a, b) => a - b);
  return starts.map((since, index) => ({ since, until: starts[index + 1] ?? window.until }));
};

/** How long a thread that started at `startedAt` was there within the period. */
export const daysWithin = ({ since, until }: Period, startedAt: number): number => Math.max(0, until - Math.max(since, startedAt)) / DAY_MS;
