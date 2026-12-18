import { BoardNotFoundError, StorageUnavailableError } from '@bot-2ch/domain/errors';
import { errAsync, okAsync } from 'neverthrow';
import { describe, expect, it, vi } from 'vitest';
import { requestApp } from '../app.fixture';
import { board, CURSOR, SLUG, thread } from '../domain.fixture';
import type { BoardService, ThreadService } from '../services/types';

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
