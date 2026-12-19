import { describe, expect, it } from 'vitest';

import { fieldOf, isRecord, sha16, toIOError } from './values.ts';

describe('isRecord', () => {
  it.each<[unknown, boolean]>([
    [{}, true],
    [{ a: 1 }, true],
    [[], false],
    [null, false],
    ['x', false],
    [undefined, false],
  ])('%o → %s', (value, expected) => {
    expect(isRecord(value)).toBe(expected);
  });
});

describe('fieldOf', () => {
  it('reads a field of an object or an array and nothing of anything else', () => {
    expect(fieldOf({ a: 1 }, 'a')).toBe(1);
    expect(fieldOf([5], '0')).toBe(5);
    expect(fieldOf({ a: 1 }, 'b')).toBeUndefined();
    expect(fieldOf('abc', 'length')).toBeUndefined();
    expect(fieldOf(null, 'a')).toBeUndefined();
    expect(fieldOf(undefined, 'a')).toBeUndefined();
  });
});

describe('toIOError', () => {
  it('keeps a string code and nothing else', () => {
    expect(toIOError(Object.assign(new Error('x'), { code: 'ENOENT' }))).toEqual({ kind: 'io', code: 'ENOENT' });
    expect(toIOError({ code: 5 })).toEqual({ kind: 'io', code: null });
    expect(toIOError('boom')).toEqual({ kind: 'io', code: null });
  });
});

describe('sha16', () => {
  it('is the first 16 hex digits of sha256', () => {
    // printf 'o/r' | shasum -a 256
    expect(sha16('o/r')).toBe('964584196b5c2751');
  });
});
