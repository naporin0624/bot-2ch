import { MAX_QUERY_CHARS } from '@bot-2ch/domain/schemas';
import { describe, expect, it } from 'vitest';
import { isTooLong, validateSearch } from './search-params';

const LONGEST = 'a'.repeat(MAX_QUERY_CHARS);

describe('validateSearch', () => {
  it.each<[name: string, raw: unknown, q: string | undefined]>([
    ['trims text', ' a b ', 'a b'],
    ['reads a number as text (the router parses ?q=2026)', 2026, '2026'],
    ['reads a boolean as text', false, 'false'],
    ['keeps a query over the limit, for the box', `${LONGEST}a`, `${LONGEST}a`],
    ['has no query for a missing one', undefined, undefined],
    ['has no query for a list', ['a'], undefined],
    ['has no query for null', null, undefined],
  ])('%s', (_name, raw, q) => {
    expect(validateSearch({ q: raw })).toEqual({ q, board: undefined });
  });

  it.each([
    ['keeps a board', 'news', 'news'],
    ['ignores an invalid board', 'NEWS!', undefined],
  ])('%s', (_name, raw, board) => {
    expect(validateSearch({ board: raw })).toEqual({ q: undefined, board });
  });
});

describe('isTooLong', () => {
  it.each([
    [LONGEST, false],
    [`${LONGEST}a`, true],
  ])('%#', (q, expected) => {
    expect(isTooLong(q)).toBe(expected);
  });
});
