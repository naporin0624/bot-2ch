import { describe, expect, it } from 'vitest';
import { timeOf } from './rfc-3339';

describe('timeOf', () => {
  it.each([
    ['2026-12-25T21:15:54Z', '2026-12-25T21:15:54.000Z'],
    ['2026-12-26T06:15:54.381+09:00', '2026-12-25T21:15:54.381Z'],
    ['2026-12-25t21:15:54z', '2026-12-25T21:15:54.000Z'],
  ])('reads %s', (text, time) => {
    expect(timeOf(text)).toBe(Date.parse(time));
  });

  it.each(['', '2026-12-26', '2026-12-26T06:15:54', '2026-12-26 06:15 (Z)', '2026-12-26T06:15Z', 'x2026-12-25T21:15:54Z', '2026-12-25T21:15:54Zx', '2026-02-30T00:00:00Z', '2026-12-25T24:00:00Z'])(
    'does not take %j',
    (text) => {
      expect(timeOf(text)).toBeUndefined();
    },
  );
});
