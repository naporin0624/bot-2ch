import { err, ok } from 'neverthrow';
import { describe, expect, it } from 'vitest';
import { ValidationError } from './errors';
import { decodeHotCursor, encodeHotCursor, hotPage } from './hot-cursor';
import type { HotOrder } from './hot-cursor';

const badCursor = err(new ValidationError([{ path: 'cursor', message: 'invalid cursor' }]));
const ID = '01JF0000000000000000000000';
const momentum24h: HotOrder = { sort: 'momentum', window: '24h' };
const latest24h: HotOrder = { sort: 'latest', window: '24h' };
const NOW = 10_000;
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

describe('hot cursor', () => {
  it.each([
    { order: momentum24h, until: 1000, last: { count: 3, lastPostedAt: 990, id: ID }, text: `h1_md_rs_3_ri_${ID}` },
    { order: { sort: 'momentum', window: '1h' }, until: 36, last: { count: 0, lastPostedAt: 0, id: 'a' }, text: 'h1_mh_10_0_0_a' },
    { order: { sort: 'momentum', window: '7d' }, until: 1, last: { count: 36, lastPostedAt: 1, id: 'a-B' }, text: 'h1_mw_1_10_1_a-B' },
    { order: latest24h, until: 1000, last: { count: 3, lastPostedAt: 990, id: ID }, text: `h1_ld_rs_ri_${ID}` },
    { order: { sort: 'latest', window: '1h' }, until: 36, last: { count: 9, lastPostedAt: 35, id: 'a' }, text: 'h1_lh_10_z_a' },
    { order: { sort: 'latest', window: '7d' }, until: 1, last: { count: 9, lastPostedAt: 0, id: 'a' }, text: 'h1_lw_1_0_a' },
  ] as const)('encodes $text', ({ order, until, last, text }) => {
    expect(encodeHotCursor(order, until, last)).toBe(text);
  });

  it.each([
    { order: momentum24h, raw: `h1_md_rs_3_ri_${ID}`, position: { until: 1000, after: { kind: 'momentum', count: 3, lastPostedAt: 990, id: ID } } },
    { order: latest24h, raw: `h1_ld_rs_ri_${ID}`, position: { until: 1000, after: { kind: 'latest', lastPostedAt: 990, id: ID } } },
    { order: { sort: 'latest', window: '7d' }, raw: 'h1_lw_0_0_a', position: { until: 0, after: { kind: 'latest', lastPostedAt: 0, id: 'a' } } },
  ] as const)('decodes $raw', ({ order, raw, position }) => {
    expect(decodeHotCursor(raw, order, NOW)).toEqual(ok(position));
  });

  it.each([
    { name: 'a latest cursor for momentum', order: momentum24h, raw: `h1_ld_rs_ri_${ID}` },
    { name: 'a momentum cursor for latest', order: latest24h, raw: `h1_md_rs_3_ri_${ID}` },
    { name: 'another window', order: momentum24h, raw: `h1_mh_rs_3_ri_${ID}` },
    { name: 'another version', order: momentum24h, raw: `h2_md_rs_3_ri_${ID}` },
    { name: 'empty', order: momentum24h, raw: '' },
    { name: 'the prefix alone', order: momentum24h, raw: 'h1_md_' },
    { name: 'momentum without the count', order: momentum24h, raw: `h1_md_rs_ri_${ID}` },
    { name: 'latest with a count', order: latest24h, raw: `h1_ld_rs_3_ri_${ID}` },
    { name: 'momentum with an extra number', order: momentum24h, raw: 'h1_md_9_1_1_1_a' },
    { name: 'latest without the time', order: latest24h, raw: 'h1_ld_9_a' },
    { name: 'no separator after the prefix', order: latest24h, raw: 'h1_ld_a' },
    { name: 'a leading zero', order: latest24h, raw: 'h1_ld_01_1_a' },
    { name: 'a negative number', order: latest24h, raw: 'h1_ld_-1_1_a' },
    { name: 'an upper-case number', order: latest24h, raw: 'h1_ld_A_1_a' },
    { name: 'an empty id', order: latest24h, raw: 'h1_ld_1_1_' },
    { name: 'a bad id', order: latest24h, raw: 'h1_ld_1_1_a.b' },
    { name: 'an empty number', order: momentum24h, raw: 'h1_md_1__1_a' },
    { name: 'a key after the window end', order: latest24h, raw: 'h1_ld_1_2_a' },
    { name: 'a momentum key after the window end', order: momentum24h, raw: 'h1_md_1_1_2_a' },
  ] as const)('rejects $name', ({ order, raw }) => {
    expect(decodeHotCursor(raw, order, NOW)).toEqual(badCursor);
  });

  it('accepts a key at the window end', () => {
    expect(decodeHotCursor('h1_md_2_1_2_a', momentum24h, NOW)).toEqual(ok({ until: 2, after: { kind: 'momentum', count: 1, lastPostedAt: 2, id: 'a' } }));
  });
});

describe('hot cursor bounds: the window has ended and the key is inside it', () => {
  const at = (order: HotOrder, until: number, lastPostedAt: number) => encodeHotCursor(order, until, { count: 1, lastPostedAt, id: 'a' });
  const position = (order: HotOrder, until: number, lastPostedAt: number) =>
    order.sort === 'momentum' ? { until, after: { kind: 'momentum', count: 1, lastPostedAt, id: 'a' } } : { until, after: { kind: 'latest', lastPostedAt, id: 'a' } };

  it.each([
    { name: 'momentum, ending now, a key at the window start', order: momentum24h, until: 5 * DAY, lastPostedAt: 4 * DAY, now: 5 * DAY },
    { name: 'latest, ending before now, a key at the window start', order: latest24h, until: 5 * DAY, lastPostedAt: 4 * DAY, now: 6 * DAY },
    { name: 'latest 1h, a key at its start', order: { sort: 'latest', window: '1h' }, until: 5 * DAY, lastPostedAt: 5 * DAY - HOUR, now: 5 * DAY },
    { name: 'momentum 7d, a key at its start', order: { sort: 'momentum', window: '7d' }, until: 9 * DAY, lastPostedAt: 2 * DAY, now: 9 * DAY },
  ] as const)('accepts $name', ({ order, until, lastPostedAt, now }) => {
    expect(decodeHotCursor(at(order, until, lastPostedAt), order, now)).toEqual(ok(position(order, until, lastPostedAt)));
  });

  it.each([
    { name: 'momentum ending after now', order: momentum24h, until: 5 * DAY + 1, lastPostedAt: 5 * DAY, now: 5 * DAY },
    { name: 'latest ending after now', order: latest24h, until: 5 * DAY + 1, lastPostedAt: 5 * DAY, now: 5 * DAY },
    { name: 'momentum, a key before the window', order: momentum24h, until: 5 * DAY, lastPostedAt: 4 * DAY - 1, now: 5 * DAY },
    { name: 'latest, a key before the window', order: latest24h, until: 5 * DAY, lastPostedAt: 4 * DAY - 1, now: 5 * DAY },
    { name: 'latest 1h, a key before its window', order: { sort: 'latest', window: '1h' }, until: 5 * DAY, lastPostedAt: 5 * DAY - HOUR - 1, now: 5 * DAY },
    { name: 'momentum 7d, a key before its window', order: { sort: 'momentum', window: '7d' }, until: 9 * DAY, lastPostedAt: 2 * DAY - 1, now: 9 * DAY },
  ] as const)('rejects $name', ({ order, until, lastPostedAt, now }) => {
    expect(decodeHotCursor(at(order, until, lastPostedAt), order, now)).toEqual(badCursor);
  });
});

describe('hotPage', () => {
  const row = (id: string, count: number, lastPostedAt: number) => ({ id, count, lastPostedAt });

  it.each([
    { name: 'empty', rows: [], expected: { items: [], nextCursor: null } },
    { name: 'fits', rows: [row('b', 3, 9), row('a', 2, 8)], expected: { items: [row('b', 3, 9), row('a', 2, 8)], nextCursor: null } },
    {
      name: 'more: the cursor names the last item and the window end',
      rows: [row('c', 3, 9), row('b', 2, 8), row('a', 1, 7)],
      expected: { items: [row('c', 3, 9), row('b', 2, 8)], nextCursor: 'h1_md_a_2_8_b' },
    },
  ])('$name', ({ rows, expected }) => {
    expect(hotPage(rows, 2, momentum24h, 10)).toEqual(expected);
  });

  it('uses the order of the page, and none for an empty page', () => {
    expect(hotPage([row('b', 3, 9), row('a', 2, 8)], 1, latest24h, 10)).toEqual({ items: [row('b', 3, 9)], nextCursor: 'h1_ld_a_9_b' });
    expect(hotPage([row('b', 3, 9)], 0, latest24h, 10)).toEqual({ items: [], nextCursor: null });
  });
});
