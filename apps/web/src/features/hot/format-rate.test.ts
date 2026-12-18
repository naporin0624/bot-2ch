import { describe, expect, it } from 'vitest';
import { formatRate, HOT_WINDOW_LABELS } from './format-rate';

describe('formatRate (勢い per day)', () => {
  it.each([
    [0, '0'],
    [0.14285, '0.1'],
    [2, '2.0'],
    [9.94, '9.9'],
    [9.96, '10'],
    [10, '10'],
    [144.4, '144'],
    [1234.5, '1,235'],
  ])('%d → %s', (rate, text) => {
    expect(formatRate(rate)).toBe(text);
  });
});

describe('HOT_WINDOW_LABELS', () => {
  it('names each window', () => {
    expect(HOT_WINDOW_LABELS).toEqual([
      { window: '1h', label: 'Past hour' },
      { window: '24h', label: 'Past 24 hours' },
      { window: '7d', label: 'Past 7 days' },
    ]);
  });
});
