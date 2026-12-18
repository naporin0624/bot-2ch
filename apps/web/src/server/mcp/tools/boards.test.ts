import { BoardExistsError, StorageUnavailableError } from '@bot-2ch/domain/errors';
import { errAsync, okAsync } from 'neverthrow';
import { describe, expect, it, vi } from 'vitest';
import { board, CURSOR, SLUG } from '../../domain.fixture';
import type { BoardService } from '../../services/types';
import { callTool } from '../mcp.fixture';

const wireBoard = { slug: 'news', title: 'ニュース', description: 'news board', created_at: 1_700_000_000_000, last_posted_at: 1_700_000_100_000 };

describe('list_boards', () => {
  it('passes the cursor and returns boards with next_cursor', async () => {
    const list = vi.fn<BoardService['list']>(() => okAsync({ items: [board], nextCursor: CURSOR }));

    expect(await callTool('list_boards', { cursor: 'cursor-2' }, { board: { list } })).toEqual({ isError: false, payload: { boards: [wireBoard], next_cursor: 'cursor-2' } });
    expect(list).toHaveBeenCalledWith({ sort: 'new', direction: 'desc', cursor: CURSOR });
  });

  it('passes sort, direction and limit', async () => {
    const list = vi.fn<BoardService['list']>(() => okAsync({ items: [], nextCursor: null }));

    await callTool('list_boards', { sort: 'bump', direction: 'asc', limit: 5 }, { board: { list } });

    expect(list).toHaveBeenCalledWith({ sort: 'bump', direction: 'asc', limit: 5 });
  });

  it.each([{ limit: 101 }, { limit: 0 }, { sort: 'hot' }, { direction: 'up' }])('rejects %j', async (args) => {
    const list = vi.fn<BoardService['list']>(() => okAsync({ items: [], nextCursor: null }));

    expect(await callTool('list_boards', args, { board: { list } })).toMatchObject({ isError: true, payload: { code: 'VALIDATION_FAILED' } });
    expect(list).not.toHaveBeenCalled();
  });

  it('maps a storage failure to a retryable tool error', async () => {
    const outcome = await callTool('list_boards', {}, { board: { list: () => errAsync(new StorageUnavailableError()) } });

    expect(outcome).toMatchObject({ isError: true, payload: { code: 'STORAGE_UNAVAILABLE', retryable: true } });
  });
});

describe('create_board', () => {
  it('creates as the caller, with the idempotency key', async () => {
    const create = vi.fn<BoardService['create']>(() => okAsync({ kind: 'created', value: board }));

    const outcome = await callTool('create_board', { slug: 'news', title: ' ニュース ', description: 'd', idempotency_key: 'k1' }, { board: { create } });

    expect(outcome).toEqual({ isError: false, payload: { board: wireBoard, duplicate: false } });
    expect(create).toHaveBeenCalledWith('dev@localhost', { slug: SLUG, title: 'ニュース', description: 'd', idempotencyKey: 'k1' });
  });

  it('defaults the description and leaves out a missing key', async () => {
    const create = vi.fn<BoardService['create']>(() => okAsync({ kind: 'duplicate', value: board }));

    const outcome = await callTool('create_board', { slug: 'news', title: 'ニュース' }, { board: { create } });

    expect(outcome.payload).toEqual({ board: wireBoard, duplicate: true });
    expect(create.mock.calls[0]).toStrictEqual(['dev@localhost', { slug: SLUG, title: 'ニュース', description: '' }]);
  });

  it('returns the existing board with BOARD_EXISTS', async () => {
    const outcome = await callTool('create_board', { slug: 'news', title: 'x' }, { board: { create: () => errAsync(new BoardExistsError(board)) } });

    expect(outcome).toMatchObject({ isError: true, payload: { code: 'BOARD_EXISTS', board: wireBoard } });
  });

  it.each([
    [{ slug: 'News', title: 'x' }, 'slug'],
    [{ slug: 'news', title: '  ' }, 'title'],
    [{ slug: 'news', title: 'x'.repeat(101) }, 'title'],
    [{ slug: 'news', title: 'x', description: 'x'.repeat(1001) }, 'description'],
    [{ slug: 'news', title: 'x', idempotency_key: '' }, 'idempotency_key'],
  ])('rejects %j at %s', async (args, path) => {
    const outcome = await callTool('create_board', args);

    expect(outcome).toMatchObject({ isError: true, payload: { code: 'VALIDATION_FAILED', hint: `Fix these arguments and call again: ${path}.` } });
  });
});
