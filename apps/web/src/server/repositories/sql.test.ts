import { describe, expect, it } from 'vitest';
import { allOf, beyond, fragment, sqlDirection } from './sql';

describe('sql fragments', () => {
  it('keeps a condition and its binds together', () => {
    expect(fragment('a = ? AND b = ?', 1, 'x')).toEqual({ sql: 'a = ? AND b = ?', binds: [1, 'x'] });
  });

  it('joins the present parts with AND, binds in order', () => {
    expect(allOf([fragment('a = ?', 1), undefined, fragment('b IN (?, ?)', 2, 3)])).toEqual({ sql: '(a = ?) AND (b IN (?, ?))', binds: [1, 2, 3] });
    expect(allOf([undefined])).toEqual({ sql: '', binds: [] });
  });

  it.each([
    ['asc', 'ASC'],
    ['desc', 'DESC'],
  ] as const)('%s is %s', (direction, keyword) => {
    expect(sqlDirection(direction)).toBe(keyword);
  });

  it.each([
    ['asc', '(a, b) > (?, ?)'],
    ['desc', '(a, b) < (?, ?)'],
  ] as const)('goes strictly beyond the position %s', (direction, sql) => {
    expect(beyond('a, b', direction, [1, 'z'])).toEqual({ sql, binds: [1, 'z'] });
  });
});
