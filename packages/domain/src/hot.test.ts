import { describe, expect, it } from 'vitest';
import { DEFAULT_HOT_SORT, DEFAULT_HOT_WINDOW, compareHot, hotSortSchema, hotWindowSchema, rankHot, ratePerDay, windowMs } from './hot';
import type { HotCandidate } from './hot';

const HOUR = 60 * 60 * 1000;

describe('windowMs', () => {
  it.each([
    { window: '1h', ms: HOUR },
    { window: '24h', ms: 24 * HOUR },
    { window: '7d', ms: 7 * 24 * HOUR },
  ] as const)('$window is $ms ms', ({ window, ms }) => {
    expect(windowMs(window)).toBe(ms);
  });

  it('defaults to 24h and accepts only the three windows', () => {
    expect(DEFAULT_HOT_WINDOW).toBe('24h');
    expect(hotWindowSchema.options).toEqual(['1h', '24h', '7d']);
    expect(hotWindowSchema.safeParse('2h').success).toBe(false);
  });
});

describe('ratePerDay (勢い)', () => {
  it.each([
    { count: 0, window: '24h', rate: 0 },
    { count: 3, window: '24h', rate: 3 },
    { count: 3, window: '1h', rate: 72 },
    { count: 14, window: '7d', rate: 2 },
    { count: 1, window: '7d', rate: 1 / 7 },
  ] as const)('$count posts in $window is $rate a day', ({ count, window, rate }) => {
    expect(ratePerDay(count, window)).toBeCloseTo(rate, 12);
  });
});

const candidate = (id: string, count: number, lastPostedAt: number): HotCandidate => ({ id, count, lastPostedAt });

describe('hotSortSchema', () => {
  it('defaults to momentum and accepts only the two orders', () => {
    expect(DEFAULT_HOT_SORT).toBe('momentum');
    expect(hotSortSchema.options).toEqual(['momentum', 'latest']);
    expect(hotSortSchema.safeParse('new').success).toBe(false);
  });
});

describe('compareHot', () => {
  it.each([
    { sort: 'momentum', name: 'more posts first', a: candidate('a', 5, 1), b: candidate('b', 4, 9), sign: -1 },
    { sort: 'momentum', name: 'fewer posts later', a: candidate('a', 4, 9), b: candidate('b', 5, 1), sign: 1 },
    { sort: 'momentum', name: 'same count: the latest post first', a: candidate('a', 5, 9), b: candidate('b', 5, 1), sign: -1 },
    { sort: 'momentum', name: 'same count: an older post later', a: candidate('a', 5, 1), b: candidate('b', 5, 9), sign: 1 },
    { sort: 'momentum', name: 'same count and time: the higher id first', a: candidate('b', 5, 1), b: candidate('a', 5, 1), sign: -1 },
    { sort: 'momentum', name: 'same count and time: the lower id later', a: candidate('a', 5, 1), b: candidate('b', 5, 1), sign: 1 },
    { sort: 'momentum', name: 'the same thread ties', a: candidate('a', 5, 1), b: candidate('a', 5, 1), sign: 0 },
    { sort: 'latest', name: 'the latest post first, whatever the count', a: candidate('a', 1, 9), b: candidate('b', 5, 1), sign: -1 },
    { sort: 'latest', name: 'an older post later, whatever the count', a: candidate('a', 5, 1), b: candidate('b', 1, 9), sign: 1 },
    { sort: 'latest', name: 'same time: the higher id first', a: candidate('b', 1, 4), b: candidate('a', 9, 4), sign: -1 },
    { sort: 'latest', name: 'same time: the lower id later', a: candidate('a', 9, 4), b: candidate('b', 1, 4), sign: 1 },
    { sort: 'latest', name: 'the same thread ties', a: candidate('a', 2, 4), b: candidate('a', 3, 4), sign: 0 },
  ] as const)('$sort: $name', ({ sort, a, b, sign }) => {
    expect(Math.sign(compareHot(sort)(a, b))).toBe(sign);
  });
});

describe('rankHot', () => {
  const rows = [candidate('a', 1, 5), candidate('c', 3, 1), candidate('b', 3, 1), candidate('d', 3, 2), candidate('e', 2, 9)];

  it.each([
    { sort: 'momentum', limit: 4, ids: ['d', 'c', 'b', 'e'] },
    { sort: 'momentum', limit: 10, ids: ['d', 'c', 'b', 'e', 'a'] },
    { sort: 'latest', limit: 3, ids: ['e', 'a', 'd'] },
    { sort: 'latest', limit: 10, ids: ['e', 'a', 'd', 'c', 'b'] },
  ] as const)('$sort keeps the first $limit', ({ sort, limit, ids }) => {
    expect(rankHot(rows, limit, sort).map((row) => row.id)).toEqual(ids);
    expect(rows.map((row) => row.id)).toEqual(['a', 'c', 'b', 'd', 'e']);
  });
});
