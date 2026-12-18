import { ValidationError } from '@bot-2ch/domain/errors';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  attachmentIDSchema,
  boardSlugSchema,
  idempotencyKeySchema,
  pageCursorSchema,
  postNoSchema,
  principalSchema,
  queryCountSchema,
  queryOffsetSchema,
  queryPostNoSchema,
  searchModeSchema,
  threadSortSchema,
  threadIDSchema,
  toValidationError,
  updatesCursorSchema,
} from './schemas';

const parses = (schema: z.ZodType, value: unknown): boolean => schema.safeParse(value).success;

describe('wire schemas', () => {
  it.each(['ab', 'news', 'a-1', 'x'.repeat(32)])('accepts the slug %j', (slug) => expect(parses(boardSlugSchema, slug)).toBe(true));
  it.each(['a', 'x'.repeat(33), 'News', 'a_b', 'a b', ''])('rejects the slug %j', (slug) => expect(parses(boardSlugSchema, slug)).toBe(false));

  it.each([threadIDSchema, attachmentIDSchema])('accepts a ULID', (schema) => expect(parses(schema, '01JFZ8Y3X5K7M9N0P1Q2R3S4T5')).toBe(true));
  it.each(['01JFZ8Y3X5K7M9N0P1Q2R3S4T', '01JFZ8Y3X5K7M9N0P1Q2R3S4T56', '01jfz8y3x5k7m9n0p1q2r3s4t5', '01JFZ8Y3X5K7M9N0P1Q2R3S4TU', 'x01JFZ8Y3X5K7M9N0P1Q2R3S4T5'])('rejects the ULID %j', (id) => {
    expect(parses(threadIDSchema, id)).toBe(false);
    expect(parses(attachmentIDSchema, id)).toBe(false);
  });

  it.each([1, 1000])('accepts the post number %d', (no) => expect(parses(postNoSchema, no)).toBe(true));
  it.each([0, 1001, 1.5, '1'])('rejects the post number %j', (no) => expect(parses(postNoSchema, no)).toBe(false));

  it.each([
    ['1', 1],
    ['1000', 1000],
  ])('coerces the query post number %j', (raw, no) => expect(queryPostNoSchema.parse(raw)).toBe(no));
  it.each(['0', '1001', 'x', '1.5'])('rejects the query post number %j', (raw) => expect(parses(queryPostNoSchema, raw)).toBe(false));

  it('coerces counts from 1 and offsets from 0', () => {
    expect(queryCountSchema.parse('1')).toBe(1);
    expect(parses(queryCountSchema, '0')).toBe(false);
    expect(parses(queryCountSchema, '1.5')).toBe(false);
    expect(queryOffsetSchema.parse('0')).toBe(0);
    expect(parses(queryOffsetSchema, '-1')).toBe(false);
    expect(parses(queryOffsetSchema, '0.5')).toBe(false);
  });

  it.each([
    [principalSchema, 320],
    [pageCursorSchema, 512],
    [updatesCursorSchema, 512],
    [idempotencyKeySchema, 128],
  ] as const)('bounds a string to 1..%#', (schema, max) => {
    expect(parses(schema, 'a')).toBe(true);
    expect(parses(schema, 'a'.repeat(max))).toBe(true);
    expect(parses(schema, '')).toBe(false);
    expect(parses(schema, 'a'.repeat(max + 1))).toBe(false);
  });
});

describe('schema messages and enums', () => {
  it('explains a bad slug and a bad ULID', () => {
    expect(boardSlugSchema.safeParse('A').error?.issues[0]?.message).toBe('lowercase letters, digits and -, 2 to 32 characters');
    expect(threadIDSchema.safeParse('x').error?.issues[0]?.message).toBe('a ULID');
    expect(attachmentIDSchema.safeParse('x').error?.issues[0]?.message).toBe('a ULID');
  });

  it.each(['api', 'mcp', 'ws', 'files', 'search', 'assets'])('reserves the slug %s', (slug) => {
    expect(boardSlugSchema.safeParse(slug).error?.issues[0]?.message).toBe('reserved for a site path');
  });

  it('accepts slugs that only contain a reserved word', () => {
    expect(parses(boardSlugSchema, 'api-talk')).toBe(true);
    expect(parses(boardSlugSchema, 'wss')).toBe(true);
  });

  it('accepts every sort and search mode', () => {
    expect(threadSortSchema.options).toEqual(['bump', 'new']);
    expect(searchModeSchema.options).toEqual(['keyword', 'semantic', 'hybrid']);
  });
});

describe('toValidationError', () => {
  it('names each violating field by its dotted path', () => {
    const result = z.object({ a: z.object({ b: z.string() }), c: z.number() }).safeParse({ a: { b: 1 }, c: 'x' });

    const error = toValidationError(result.error ?? new z.ZodError([]));

    expect(error).toBeInstanceOf(ValidationError);
    expect(error.issues.map((issue) => issue.path)).toEqual(['a.b', 'c']);
    expect(error.issues.every((issue) => issue.message.length > 0)).toBe(true);
  });

  it('names a root-level failure (root)', () => {
    const result = z.string().safeParse(1);

    expect(toValidationError(result.error ?? new z.ZodError([])).issues.map((issue) => issue.path)).toEqual(['(root)']);
  });
});
