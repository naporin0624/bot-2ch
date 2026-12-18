import { boardSlugSchema } from '@bot-2ch/domain/schemas';
import { isNotFound } from '@tanstack/react-router';
import { describe, expect, it } from 'vitest';
import { ApiError } from '../api/client';
import { pageTitle, parseOrNotFound, rethrowNotFound, SITE_NAME } from './page';

const thrownBy = (run: () => unknown): unknown => {
  try {
    run();
  } catch (error) {
    return error;
  }
  return undefined;
};

describe('pageTitle', () => {
  it('puts the page before the site name, and is the site name alone without one', () => {
    expect(pageTitle('雑談スレ')).toBe(`雑談スレ | ${SITE_NAME}`);
    expect(pageTitle(undefined)).toBe(SITE_NAME);
    expect(pageTitle('')).toBe(SITE_NAME);
    expect(SITE_NAME).toBe('bot-2ch');
  });
});

describe('parseOrNotFound', () => {
  it('parses a valid param', () => {
    expect(parseOrNotFound(boardSlugSchema, 'news')).toBe('news');
  });

  it('throws notFound for an invalid one (a 404, not the default error screen)', () => {
    expect(isNotFound(thrownBy(() => parseOrNotFound(boardSlugSchema, 'NOT A SLUG')))).toBe(true);
  });
});

describe('rethrowNotFound', () => {
  it('turns an API 404 into notFound', () => {
    expect(isNotFound(thrownBy(() => rethrowNotFound(new ApiError(404, 'THREAD_NOT_FOUND'))))).toBe(true);
  });

  it.each([new ApiError(503, 'STORAGE_UNAVAILABLE'), new Error('boom')])('rethrows anything else as it is: %s', (given) => {
    expect(thrownBy(() => rethrowNotFound(given))).toBe(given);
  });
});
