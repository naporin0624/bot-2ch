import { encodePageCursor } from '@bot-2ch/domain/cursor';
import type { PageOrder } from '@bot-2ch/domain/cursor';
import { ValidationError } from '@bot-2ch/domain/errors';
import { err, ok } from 'neverthrow';
import { describe, expect, it } from 'vitest';
import { pageOf, readCursor } from './page';

const key = (n: number) => ({ at: n, id: `i${n}` });
const order: PageOrder = { sort: 'new', direction: 'asc' };

describe('pageOf', () => {
  it.each([
    [[], { items: [], nextCursor: null }],
    [[1, 2], { items: [1, 2], nextCursor: null }],
    [[1, 2, 3], { items: [1, 2], nextCursor: encodePageCursor(order, key(2)) }],
  ])('%j with size 2', (rows, expected) => {
    expect(pageOf(rows, 2, key, order)).toEqual(expected);
  });

  it('gives no cursor for an empty page size', () => {
    expect(pageOf([1], 0, key, order)).toEqual({ items: [], nextCursor: null });
  });
});

describe('readCursor', () => {
  it('starts at the top without a cursor', () => {
    expect(readCursor(undefined, order)).toEqual(ok(undefined));
  });

  it('decodes a cursor of the same order', () => {
    expect(readCursor(encodePageCursor(order, key(3)), order)).toEqual(ok(key(3)));
  });

  it('rejects a cursor of another order', () => {
    expect(readCursor(encodePageCursor({ sort: 'new', direction: 'desc' }, key(3)), order)).toEqual(err(new ValidationError([{ path: 'cursor', message: 'invalid cursor' }])));
  });
});
