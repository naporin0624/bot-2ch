import { z } from 'zod';

// hot_threads (勢い): posts in the window / the window's length, reported per day. Within one window the length is
// fixed, so the post count orders the threads; ties go to the latest post, then the higher id (the SQL uses the same).

export const hotWindowSchema = z.enum(['1h', '24h', '7d']);
export type HotWindow = z.output<typeof hotWindowSchema>;
export const DEFAULT_HOT_WINDOW: HotWindow = '24h';

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

export const windowMs = (window: HotWindow): number => {
  switch (window) {
    case '1h':
      return HOUR_MS;
    case '24h':
      return DAY_MS;
    case '7d':
      return 7 * DAY_MS;
    default: {
      const _exhaustive: never = window;
      return _exhaustive;
    }
  }
};

export const ratePerDay = (count: number, window: HotWindow): number => (count * DAY_MS) / windowMs(window);

export type HotCandidate = { readonly id: string; readonly count: number; readonly lastPostedAt: number };

const compareIDDescending = (a: string, b: string): number => {
  if (a < b) return 1;
  if (a > b) return -1;
  return 0;
};

export const compareHot = (a: HotCandidate, b: HotCandidate): number => b.count - a.count || b.lastPostedAt - a.lastPostedAt || compareIDDescending(a.id, b.id);

export const rankHot = <T extends HotCandidate>(rows: readonly T[], limit: number): readonly T[] => rows.toSorted(compareHot).slice(0, limit);
