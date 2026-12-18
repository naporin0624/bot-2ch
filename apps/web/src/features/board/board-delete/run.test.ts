import type { BoardSlug } from '@bot-2ch/domain/model';
import { describe, expect, it, vi } from 'vitest';
import { ApiError } from '../../api/client';
import { createBoardDelete, failureOf } from './run';
import type { BoardDeleteDeps } from './run';

const board = 'news' as BoardSlug;

const flush = async () => {
  for (let i = 0; i < 5; i += 1) await Promise.resolve();
};

const setup = (answer: () => Promise<void>) => {
  let calls: readonly string[] = [];
  const log = (entry: string) => {
    calls = [...calls, entry];
  };
  const deps: BoardDeleteDeps = {
    deleteBoard: vi.fn<BoardDeleteDeps['deleteBoard']>(async (slug, reason) => {
      log(`delete ${slug} ${reason}`);
      return answer();
    }),
    forgetBoard: (slug) => log(`forget ${slug}`),
    navigateHome: () => log('home'),
  };
  const driver = createBoardDelete(board, deps);
  const fill = () => {
    driver.dispatch({ kind: 'open' });
    driver.dispatch({ kind: 'reasonChanged', value: ' spam ' });
    driver.dispatch({ kind: 'typedChanged', value: 'news' });
  };
  return { driver, deps, fill, calls: () => calls };
};

describe('failureOf', () => {
  it.each<[string, unknown, string]>([
    ['a 404: the board is already gone', new ApiError(404, 'BOARD_NOT_FOUND'), 'notFound'],
    ['a 403: not an admin (or a refused cross-site check)', new ApiError(403, 'FORBIDDEN'), 'forbidden'],
    ['a 400: the reason did not pass', new ApiError(400, 'VALIDATION_FAILED'), 'invalid'],
    ['a 503', new ApiError(503, 'STORAGE_UNAVAILABLE'), 'unavailable'],
    ['a network failure', new TypeError('Failed to fetch'), 'unavailable'],
    ['something else that carries a 404 status', Object.assign(new Error('x'), { status: 404 }), 'unavailable'],
  ])('%s', (_name, error, expected) => {
    expect(failureOf(error)).toBe(expected);
  });
});

describe('createBoardDelete', () => {
  it('sends one request, then forgets the board and goes home, in that order', async () => {
    const { driver, deps, fill, calls } = setup(async () => undefined);
    fill();

    driver.dispatch({ kind: 'submit' });
    driver.dispatch({ kind: 'submit' });
    expect(driver.getState()).toMatchObject({ kind: 'submitting', request: 'sent' });
    await flush();

    expect(deps.deleteBoard).toHaveBeenCalledOnce();
    expect(calls()).toEqual(['delete news spam', 'forget news', 'home']);
    expect(driver.getState()).toEqual({ kind: 'done', board, nav: 'issued' });
  });

  it('keeps the dialog open with the failure when the request fails, and retries on submit', async () => {
    let fail = true;
    const { driver, fill, calls } = setup(async () => (fail ? Promise.reject(new ApiError(503, 'STORAGE_UNAVAILABLE')) : undefined));
    fill();

    driver.dispatch({ kind: 'submit' });
    await flush();
    expect(driver.getState()).toMatchObject({ kind: 'failed', failure: 'unavailable' });
    expect(calls()).toEqual(['delete news spam']);

    fail = false;
    driver.dispatch({ kind: 'submit' });
    await flush();
    expect(calls()).toEqual(['delete news spam', 'delete news spam', 'forget news', 'home']);
  });

  it('treats a 404 as done: the board is already gone', async () => {
    const { driver, fill, calls } = setup(async () => Promise.reject(new ApiError(404, 'BOARD_NOT_FOUND')));
    fill();

    driver.dispatch({ kind: 'submit' });
    await flush();

    expect(calls()).toEqual(['delete news spam', 'forget news', 'home']);
  });

  it('forgets the board but does not navigate when the answer comes after the control is gone', async () => {
    let answer: () => void = () => undefined;
    const { driver, fill, calls } = setup(async () => new Promise<void>((resolve) => (answer = resolve)));
    fill();

    driver.dispatch({ kind: 'submit' });
    driver.dispatch({ kind: 'detached' });
    answer();
    await flush();

    expect(calls()).toEqual(['delete news spam', 'forget news']);
    expect(driver.getState()).toEqual({ kind: 'detached', board, answer: 'settled' });
  });
});
