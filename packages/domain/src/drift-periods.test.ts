import { describe, expect, it } from 'vitest';
import { daysWithin, driftPeriodsOf } from './drift-periods';

const at = (text: string) => Date.parse(text);
const shown = (periods: ReturnType<typeof driftPeriodsOf>) => periods.map(({ since, until }) => [new Date(since).toISOString(), new Date(until).toISOString()]);

describe('driftPeriodsOf', () => {
  it('cuts at Monday 00:00 in Japan', () => {
    expect(shown(driftPeriodsOf({ since: at('2026-12-18T00:00:00Z'), until: at('2026-12-29T00:00:00Z') }))).toEqual([
      ['2026-12-18T00:00:00.000Z', '2026-12-20T15:00:00.000Z'],
      ['2026-12-20T15:00:00.000Z', '2026-12-27T15:00:00.000Z'],
      ['2026-12-27T15:00:00.000Z', '2026-12-29T00:00:00.000Z'],
    ]);
  });

  it('cuts at the split too', () => {
    expect(shown(driftPeriodsOf({ since: at('2026-12-22T00:00:00Z'), until: at('2026-12-26T00:00:00Z'), split: at('2026-12-25T21:15:54Z') }))).toEqual([
      ['2026-12-22T00:00:00.000Z', '2026-12-25T21:15:54.000Z'],
      ['2026-12-25T21:15:54.000Z', '2026-12-26T00:00:00.000Z'],
    ]);
  });

  it.each(['2026-12-22T00:00:00Z', '2026-12-26T00:00:00Z', '2026-12-30T00:00:00Z', '2026-12-01T00:00:00Z'])('makes no empty period of a split at %s', (split) => {
    expect(shown(driftPeriodsOf({ since: at('2026-12-22T00:00:00Z'), until: at('2026-12-26T00:00:00Z'), split: at(split) }))).toEqual([['2026-12-22T00:00:00.000Z', '2026-12-26T00:00:00.000Z']]);
  });

  it('makes one cut of a split on a Monday, and none at a start on one', () => {
    const [monday, next] = ['2026-12-20T15:00:00.000Z', '2026-12-27T15:00:00.000Z'];
    expect(shown(driftPeriodsOf({ since: at(monday), until: at('2026-12-28T00:00:00Z'), split: at(next) }))).toEqual([
      [monday, next],
      [next, '2026-12-28T00:00:00.000Z'],
    ]);
  });
});

describe('driftPeriodsOf at the edges', () => {
  it('keeps the periods in order when the split comes after a Monday, and ends on a Monday without an empty week', () => {
    expect(shown(driftPeriodsOf({ since: at('2026-12-18T00:00:00Z'), until: at('2026-12-27T15:00:00Z'), split: at('2026-12-22T00:00:00Z') }))).toEqual([
      ['2026-12-18T00:00:00.000Z', '2026-12-20T15:00:00.000Z'],
      ['2026-12-20T15:00:00.000Z', '2026-12-22T00:00:00.000Z'],
      ['2026-12-22T00:00:00.000Z', '2026-12-27T15:00:00.000Z'],
    ]);
  });
});

describe('daysWithin', () => {
  const period = { since: at('2026-12-20T00:00:00Z'), until: at('2026-12-24T00:00:00Z') };

  it.each([
    ['the whole period for a thread that was there before', '2026-12-01T00:00:00Z', 4],
    ['from the start of a thread inside it', '2026-12-22T12:00:00Z', 1.5],
    ['none before the thread started', '2026-12-25T00:00:00Z', 0],
  ])('is %s', (_, startedAt, days) => {
    expect(daysWithin(period, at(startedAt))).toBe(days);
  });
});
