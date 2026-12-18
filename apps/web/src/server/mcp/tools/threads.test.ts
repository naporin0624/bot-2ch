import { BoardNotFoundError, RealtimeUnavailableError, ThreadNotFoundError } from '@bot-2ch/domain/errors';
import type { UpdatesCursor } from '@bot-2ch/domain/model';
import { errAsync, okAsync } from 'neverthrow';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FILE_ID } from '../../attachment.fixture';
import { CURSOR, no, SLUG, thread, THREAD_ID, visiblePost } from '../../domain.fixture';
import { fakeExecutionContext } from '../../env.fixture';
import type { RealtimeService, ThreadService } from '../../services/types';
import { callTool } from '../mcp.fixture';
import { toWireThread, toWireThreadPosts } from '../wire';

afterEach(() => {
  vi.restoreAllMocks();
});

describe('list_threads', () => {
  it('lists by bump by default', async () => {
    const list = vi.fn<ThreadService['list']>(() => okAsync({ items: [thread], nextCursor: CURSOR }));

    const outcome = await callTool('list_threads', { board: 'news' }, { thread: { list } });

    expect(outcome).toEqual({ isError: false, payload: { threads: [toWireThread(thread)], next_cursor: 'cursor-2' } });
    expect(list).toHaveBeenCalledWith({ board: SLUG, sort: 'bump', direction: 'desc' });
  });

  it('passes sort, direction, limit, query and cursor', async () => {
    const list = vi.fn<ThreadService['list']>(() => okAsync({ items: [], nextCursor: null }));

    await callTool('list_threads', { board: 'news', sort: 'new', direction: 'asc', limit: 7, query: ' 猫 ', cursor: 'cursor-2' }, { thread: { list } });

    expect(list).toHaveBeenCalledWith({ board: SLUG, sort: 'new', direction: 'asc', limit: 7, query: '猫', cursor: CURSOR });
  });

  it.each([{ sort: 'hot' }, { direction: 'up' }, { limit: 101 }, { query: '' }])('rejects %j', async (args) => {
    expect(await callTool('list_threads', { board: 'news', ...args })).toMatchObject({ isError: true, payload: { code: 'VALIDATION_FAILED' } });
  });

  it('points to list_boards when the board is missing', async () => {
    const outcome = await callTool('list_threads', { board: 'news' }, { thread: { list: (input) => errAsync(new BoardNotFoundError(input.board)) } });

    expect(outcome).toMatchObject({ isError: true, payload: { code: 'BOARD_NOT_FOUND', hint: 'Find an existing board with list_boards or search.' } });
  });
});

describe('create_thread', () => {
  const created = vi.fn<ThreadService['create']>(() => okAsync({ kind: 'created', value: { thread, post: visiblePost } }));

  it('creates the thread with its first post as the caller', async () => {
    const outcome = await callTool(
      'create_thread',
      { board: 'news', title: '雑談スレ', author: '名無し#s', body: 'hi', attachment_ids: [FILE_ID], idempotency_key: 'k' },
      { thread: { create: created }, realtime: { notify: () => okAsync(undefined) } },
    );

    expect(outcome).toEqual({ isError: false, payload: { thread_id: THREAD_ID, no: 1, author_display: '名無し◆AbCdEfGhIj', trip: 'AbCdEfGhIj', duplicate: false } });
    expect(created).toHaveBeenCalledWith('dev@localhost', { board: SLUG, title: '雑談スレ', author: '名無し#s', body: 'hi', attachmentIDs: [FILE_ID], idempotencyKey: 'k' });
  });

  it('signals the board room after a new thread, through waitUntil', async () => {
    const notify = vi.fn<RealtimeService['notify']>(() => okAsync(undefined));
    const ctx = fakeExecutionContext();

    await callTool('create_thread', { board: 'news', title: 't', author: 'a', body: 'b' }, { thread: { create: created }, realtime: { notify } }, ctx);

    expect(notify).toHaveBeenCalledExactlyOnceWith({ kind: 'threadCreated', thread });
    expect(ctx.waited()).toHaveLength(1);
  });

  it('does not signal a duplicate', async () => {
    const notify = vi.fn<RealtimeService['notify']>(() => okAsync(undefined));

    const outcome = await callTool(
      'create_thread',
      { board: 'news', title: 't', author: 'a', body: 'b' },
      { thread: { create: () => okAsync({ kind: 'duplicate', value: { thread, post: visiblePost } }) }, realtime: { notify } },
    );

    expect(outcome.payload).toMatchObject({ duplicate: true });
    expect(notify).not.toHaveBeenCalled();
  });

  it('logs a failed signal and still answers ok', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const ctx = fakeExecutionContext();
    const failure = new RealtimeUnavailableError();

    const outcome = await callTool('create_thread', { board: 'news', title: 't', author: 'a', body: 'b' }, { thread: { create: created }, realtime: { notify: () => errAsync(failure) } }, ctx);
    for (const waited of ctx.waited()) await waited;

    expect(outcome.isError).toBe(false);
    expect(error).toHaveBeenCalledWith('[mcp] realtime.notify failed', 'threadCreated', failure);
  });

  it('defaults attachment_ids to none and leaves out a missing key', async () => {
    const create = vi.fn<ThreadService['create']>(() => okAsync({ kind: 'duplicate', value: { thread, post: visiblePost } }));

    await callTool('create_thread', { board: 'news', title: 't', author: 'a', body: 'b' }, { thread: { create } });

    expect(create.mock.calls[0]?.[1]).toStrictEqual({ board: SLUG, title: 't', author: 'a', body: 'b', attachmentIDs: [] });
  });

  it.each([
    [{ board: 'news', title: 't', author: '', body: 'b' }, 'author'],
    [{ board: 'news', title: 't', author: 'a', body: '' }, 'body'],
    [{ board: 'news', title: 't', author: 'a', body: 'b', attachment_ids: [FILE_ID, FILE_ID, FILE_ID, FILE_ID, FILE_ID] }, 'attachment_ids'],
    [{ board: 'news', title: '', author: 'a', body: 'b' }, 'title'],
  ])('rejects %j at %s', async (args, path) => {
    expect(await callTool('create_thread', args)).toMatchObject({ isError: true, payload: { hint: `Fix these arguments and call again: ${path}.` } });
  });
});

describe('read_thread', () => {
  const page = { thread, posts: [visiblePost], nextAfterNo: no(1), nextBeforeNo: null };

  it('takes a limit up to the service cap of 100 and refuses more', async () => {
    const read = vi.fn<ThreadService['read']>(() => okAsync(page));

    await callTool('read_thread', { thread_id: THREAD_ID, limit: 100 }, { thread: { read } });
    const refused = await callTool('read_thread', { thread_id: THREAD_ID, limit: 101 }, { thread: { read } });

    expect(read.mock.calls[0]?.[0]).toMatchObject({ limit: 100 });
    expect(refused).toMatchObject({ isError: true, payload: { code: 'VALIDATION_FAILED' } });
    expect(read).toHaveBeenCalledOnce();
  });

  it.each([
    [{}, { kind: 'after' }],
    [{ after_no: 0 }, { kind: 'after' }],
    [{ after_no: 3 }, { kind: 'after', after: no(3) }],
    [{ before_no: 3 }, { kind: 'before', before: no(3) }],
    [{ around_no: 3 }, { kind: 'around', around: no(3) }],
    [{ tail: true }, { kind: 'tail' }],
    [{ tail: false }, { kind: 'after' }],
  ])('maps %j to the window %j with max_chars 20000', async (args, window) => {
    const read = vi.fn<ThreadService['read']>(() => okAsync(page));

    const outcome = await callTool('read_thread', { thread_id: THREAD_ID, ...args }, { thread: { read } });

    expect(outcome).toEqual({ isError: false, payload: toWireThreadPosts(page) });
    expect(read.mock.calls[0]?.[0]).toStrictEqual({ threadID: THREAD_ID, window, maxChars: 20_000, order: 'asc' });
  });

  it('passes max_chars and limit', async () => {
    const read = vi.fn<ThreadService['read']>(() => okAsync(page));

    await callTool('read_thread', { thread_id: THREAD_ID, max_chars: 100, limit: 10 }, { thread: { read } });

    expect(read).toHaveBeenCalledWith({ threadID: THREAD_ID, window: { kind: 'after' }, maxChars: 100, limit: 10, order: 'asc' });
  });

  it('reads newest first with order desc', async () => {
    const read = vi.fn<ThreadService['read']>(() => okAsync({ ...page, nextBeforeNo: no(1) }));

    const outcome = await callTool('read_thread', { thread_id: THREAD_ID, order: 'desc', before_no: 9 }, { thread: { read } });

    expect(outcome).toMatchObject({ isError: false, payload: { next_before_no: 1 } });
    expect(read).toHaveBeenCalledWith({ threadID: THREAD_ID, window: { kind: 'before', before: no(9) }, maxChars: 20_000, order: 'desc' });
  });

  it.each([{ after_no: 0 }, { after_no: 3 }])('rejects %j with order desc', async (args) => {
    const read = vi.fn<ThreadService['read']>(() => okAsync(page));

    const outcome = await callTool('read_thread', { thread_id: THREAD_ID, order: 'desc', ...args }, { thread: { read } });

    expect(outcome).toMatchObject({ isError: true, payload: { code: 'VALIDATION_FAILED', hint: 'Fix these arguments and call again: order.' } });
    expect(read).not.toHaveBeenCalled();
  });

  it('rejects an unknown order', async () => {
    expect(await callTool('read_thread', { thread_id: THREAD_ID, order: 'newest' })).toMatchObject({ isError: true, payload: { code: 'VALIDATION_FAILED' } });
  });

  it('rejects two windows', async () => {
    const read = vi.fn<ThreadService['read']>(() => okAsync(page));

    const outcome = await callTool('read_thread', { thread_id: THREAD_ID, after_no: 1, tail: true }, { thread: { read } });

    expect(outcome).toMatchObject({ isError: true, payload: { code: 'VALIDATION_FAILED', hint: 'Fix these arguments and call again: window.' } });
    expect(read).not.toHaveBeenCalled();
  });

  it.each([{ after_no: -1 }, { after_no: 1001 }, { max_chars: 0 }, { max_chars: 200_001 }, { limit: 0 }, { limit: 1001 }])('rejects %j', async (args) => {
    expect((await callTool('read_thread', { thread_id: THREAD_ID, ...args })).isError).toBe(true);
  });

  it('maps ThreadNotFoundError', async () => {
    const outcome = await callTool('read_thread', { thread_id: THREAD_ID }, { thread: { read: (input) => errAsync(new ThreadNotFoundError(input.threadID)) } });

    expect(outcome).toMatchObject({ isError: true, payload: { code: 'THREAD_NOT_FOUND' } });
  });
});

describe('get_updates', () => {
  it('returns updated threads and the next cursor', async () => {
    const updates = vi.fn<ThreadService['updates']>(() => okAsync({ threads: [{ threadID: THREAD_ID, board: SLUG, title: 't', lastNo: no(4), newCount: 2 }], nextSince: 's2' as UpdatesCursor }));

    const outcome = await callTool('get_updates', { since: 's1', board: 'news' }, { thread: { updates } });

    expect(outcome).toEqual({ isError: false, payload: { threads: [{ thread_id: THREAD_ID, board: 'news', title: 't', last_no: 4, new_count: 2 }], next_since: 's2' } });
    expect(updates).toHaveBeenCalledWith({ since: 's1', board: SLUG });
  });

  it('passes a limit and refuses one above the cap', async () => {
    const updates = vi.fn<ThreadService['updates']>(() => okAsync({ threads: [], nextSince: 's2' as UpdatesCursor }));

    await callTool('get_updates', { limit: 3 }, { thread: { updates } });
    const refused = await callTool('get_updates', { limit: 501 }, { thread: { updates } });

    expect(updates).toHaveBeenCalledExactlyOnceWith({ limit: 3 });
    expect(refused).toMatchObject({ isError: true, payload: { code: 'VALIDATION_FAILED' } });
  });
});
