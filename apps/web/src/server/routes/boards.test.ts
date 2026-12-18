import { BoardNotFoundError, ForbiddenError, StorageUnavailableError } from '@bot-2ch/domain/errors';
import { CSRF_HEADER } from '../csrf-header';
import { errAsync, okAsync } from 'neverthrow';
import { describe, expect, it, vi } from 'vitest';
import { requestApp } from '../app.fixture';
import { board, CURSOR, SLUG, thread } from '../domain.fixture';
import type { BoardService, ModerationService, ThreadService } from '../services/types';

describe('GET /api/boards', () => {
  it('lists boards from the cursor', async () => {
    const list = vi.fn<BoardService['list']>(() => okAsync({ items: [board], nextCursor: null }));

    const res = await requestApp('/api/boards?cursor=cursor-2', { board: { list } });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ items: [board], nextCursor: null });
    expect(list).toHaveBeenCalledWith({ sort: 'new', direction: 'desc', cursor: CURSOR });
  });

  it('lists from the start without a cursor', async () => {
    const list = vi.fn<BoardService['list']>(() => okAsync({ items: [], nextCursor: CURSOR }));

    const res = await requestApp('/api/boards', { board: { list } });

    expect(await res.json()).toEqual({ items: [], nextCursor: 'cursor-2' });
    expect(list).toHaveBeenCalledWith({ sort: 'new', direction: 'desc' });
  });

  it('maps a storage failure to 503', async () => {
    const res = await requestApp('/api/boards', { board: { list: () => errAsync(new StorageUnavailableError()) } });

    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: 'STORAGE_UNAVAILABLE' });
  });

  it('passes sort, direction and limit', async () => {
    const list = vi.fn<BoardService['list']>(() => okAsync({ items: [], nextCursor: null }));

    await requestApp('/api/boards?sort=bump&direction=asc&limit=5', { board: { list } });

    expect(list).toHaveBeenCalledWith({ sort: 'bump', direction: 'asc', limit: 5 });
  });

  it.each(['limit=0', 'limit=101', 'limit=x', 'sort=hot', 'direction=up'])('rejects ?%s', async (query) => {
    expect((await requestApp(`/api/boards?${query}`)).status).toBe(400);
  });

  it('rejects an empty cursor', async () => {
    const res = await requestApp('/api/boards?cursor=');

    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ error: 'VALIDATION_FAILED', details: [{ path: 'cursor' }] });
  });
});

describe('GET /api/boards/:slug', () => {
  it('returns the board', async () => {
    const get = vi.fn<BoardService['get']>(() => okAsync(board));

    const res = await requestApp('/api/boards/news', { board: { get } });

    expect(await res.json()).toEqual(board);
    expect(get).toHaveBeenCalledWith(SLUG);
  });

  it('maps BoardNotFoundError to 404', async () => {
    const res = await requestApp('/api/boards/news', { board: { get: (slug) => errAsync(new BoardNotFoundError(slug)) } });

    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: 'BOARD_NOT_FOUND' });
  });

  it('rejects a malformed slug before the service', async () => {
    const get = vi.fn<BoardService['get']>(() => okAsync(board));

    const res = await requestApp('/api/boards/NEWS', { board: { get } });

    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ error: 'VALIDATION_FAILED', details: [{ path: 'slug' }] });
    expect(get).not.toHaveBeenCalled();
  });
});

describe('GET /api/boards/:slug/threads', () => {
  it('lists by bump order unless asked otherwise', async () => {
    const list = vi.fn<ThreadService['list']>(() => okAsync({ items: [thread], nextCursor: null }));

    const res = await requestApp('/api/boards/news/threads', { thread: { list } });

    expect(await res.json()).toEqual({ items: [thread], nextCursor: null });
    expect(list).toHaveBeenCalledWith({ board: SLUG, sort: 'bump', direction: 'desc' });
  });

  it('passes sort and cursor through', async () => {
    const list = vi.fn<ThreadService['list']>(() => okAsync({ items: [], nextCursor: null }));

    await requestApp('/api/boards/news/threads?sort=new&direction=asc&limit=7&query=%20%E7%8C%AB%20&cursor=cursor-2', { thread: { list } });

    expect(list).toHaveBeenCalledWith({ board: SLUG, sort: 'new', direction: 'asc', limit: 7, query: '猫', cursor: CURSOR });
  });

  it('maps BoardNotFoundError from the thread list to 404', async () => {
    const res = await requestApp('/api/boards/news/threads', { thread: { list: (input) => errAsync(new BoardNotFoundError(input.board)) } });

    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: 'BOARD_NOT_FOUND' });
  });

  it.each(['limit=101', 'direction=up', 'query='])('rejects ?%s', async (query) => {
    expect((await requestApp(`/api/boards/news/threads?${query}`)).status).toBe(400);
  });

  it('rejects an unknown sort', async () => {
    const res = await requestApp('/api/boards/news/threads?sort=hot');

    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ details: [{ path: 'sort' }] });
  });
});

describe('DELETE /api/boards/:slug (admins, from the page)', () => {
  const ORIGIN = 'http://localhost';
  const headers = { origin: ORIGIN, [CSRF_HEADER]: '1', 'content-type': 'application/json' };
  const deleteRequest = (init: { readonly headers?: Record<string, string>; readonly body?: string } = {}): RequestInit => ({
    method: 'DELETE',
    headers: init.headers ?? headers,
    body: init.body ?? JSON.stringify({ reason: 'spam' }),
  });

  it('deletes the board through the same service as delete_board, as the verified principal', async () => {
    const deleteBoard = vi.fn<ModerationService['deleteBoard']>(() => okAsync(undefined));

    const res = await requestApp('/api/boards/news', { moderation: { deleteBoard } }, deleteRequest());

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ deleted: { board: 'news' } });
    expect(deleteBoard).toHaveBeenCalledWith('dev@localhost', { board: SLUG, reason: 'spam' });
  });

  it.each<[string, Record<string, string>]>([
    ['no Origin', { [CSRF_HEADER]: '1', 'content-type': 'application/json' }],
    ['another Origin', { ...headers, origin: 'https://evil.example' }],
    ['no custom header', { origin: ORIGIN, 'content-type': 'application/json' }],
    ['a form body', { ...headers, 'content-type': 'application/x-www-form-urlencoded' }],
  ])('refuses a request with %s before the service', async (_name, requestHeaders) => {
    const deleteBoard = vi.fn<ModerationService['deleteBoard']>(() => okAsync(undefined));

    const res = await requestApp('/api/boards/news', { moderation: { deleteBoard } }, deleteRequest({ headers: requestHeaders }));

    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: 'FORBIDDEN' });
    expect(deleteBoard).not.toHaveBeenCalled();
  });

  it.each<[string, Error & { statusCode: number; code: string }, number]>([
    ['a non-admin', new ForbiddenError('delete_board'), 403],
    ['a board that is already gone', new BoardNotFoundError(SLUG), 404],
    ['storage down', new StorageUnavailableError(), 503],
  ])('maps %s', async (_name, error, status) => {
    const res = await requestApp('/api/boards/news', { moderation: { deleteBoard: () => errAsync(error as ForbiddenError) } }, deleteRequest());

    expect(res.status).toBe(status);
    expect(await res.json()).toEqual({ error: error.code });
  });

  it.each<[string, string]>([
    ['no reason', '{}'],
    ['a blank reason', JSON.stringify({ reason: '  ' })],
    ['a reason over 500 characters', JSON.stringify({ reason: 'a'.repeat(501) })],
  ])('rejects %s', async (_name, body) => {
    const deleteBoard = vi.fn<ModerationService['deleteBoard']>(() => okAsync(undefined));

    const res = await requestApp('/api/boards/news', { moderation: { deleteBoard } }, deleteRequest({ body }));

    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ error: 'VALIDATION_FAILED', details: [{ path: 'reason' }] });
    expect(deleteBoard).not.toHaveBeenCalled();
  });

  it('trims the reason', async () => {
    const deleteBoard = vi.fn<ModerationService['deleteBoard']>(() => okAsync(undefined));

    await requestApp('/api/boards/news', { moderation: { deleteBoard } }, deleteRequest({ body: JSON.stringify({ reason: ' spam ' }) }));

    expect(deleteBoard).toHaveBeenCalledWith('dev@localhost', { board: SLUG, reason: 'spam' });
  });
});
