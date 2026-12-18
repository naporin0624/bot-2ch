import { BoardNotFoundError, RateLimitedError, StorageUnavailableError, ValidationError } from '@bot-2ch/domain/errors';
import type { BoardSlug } from '@bot-2ch/domain/model';
import { describe, expect, it } from 'vitest';
import { errorBody, errorHeaders } from './http-error';

describe('errorBody', () => {
  it('carries the issues of a validation error', () => {
    expect(errorBody(new ValidationError([{ path: 'after', message: 'must be a post number' }]))).toEqual({
      error: 'VALIDATION_FAILED',
      details: [{ path: 'after', message: 'must be a post number' }],
    });
  });

  it.each([
    [new BoardNotFoundError('news' as BoardSlug), 'BOARD_NOT_FOUND'],
    [new StorageUnavailableError(), 'STORAGE_UNAVAILABLE'],
    [new RateLimitedError(1000), 'RATE_LIMITED'],
  ])('is only the code for %s', (error, code) => {
    expect(errorBody(error)).toStrictEqual({ error: code });
  });
});

describe('errorHeaders', () => {
  it.each([
    [1000, '1'],
    [1001, '2'],
    [1, '1'],
    [0, '0'],
    [59_999, '60'],
  ])('a rate limit of %d ms asks to retry after %s s', (ms, seconds) => {
    expect(errorHeaders(new RateLimitedError(ms))).toEqual({ 'Retry-After': seconds });
  });

  it('has no headers for other errors', () => {
    expect(errorHeaders(new StorageUnavailableError())).toEqual({});
  });
});
