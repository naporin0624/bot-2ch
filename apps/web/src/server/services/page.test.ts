import { encodePageCursor } from '@bot-2ch/domain/cursor';
import type { PageCursor } from '@bot-2ch/domain/model';
import { ok } from 'neverthrow';
import { describe, expect, it } from 'vitest';
import { pageOf, readCursor } from './page';

const key = (n: number) => ({ at: n, id: `i${n}` });

describe('pageOf', () => {
  it.each([
    [[], { items: [], nextCursor: null }],
    [[1, 2], { items: [1, 2], nextCursor: null }],
    [[1, 2, 3], { items: [1, 2], nextCursor: encodePageCursor(key(2)) }],
  ])('%j with size 2', (rows, expected) => {
    expect(pageOf(rows, 2, key)).toEqual(expected);
  });

  it('gives no cursor for an empty page size', () => {
    expect(pageOf([1], 0, key)).toEqual({ items: [], nextCursor: null });
  });
});

describe('readCursor', () => {
  it('starts at the top without a cursor', () => {
    expect(readCursor(undefined)).toEqual(ok(undefined));
  });

  it('decodes a cursor', () => {
    expect(readCursor(encodePageCursor(key(3)) as PageCursor)).toEqual(ok(key(3)));
  });
});
