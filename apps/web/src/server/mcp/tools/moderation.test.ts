import type { BoardSlug, SearchCursor } from '@bot-2ch/domain/model';
import { BoardNotFoundError, ForbiddenError, RateLimitedError, ThreadAlreadyOnBoardError, ThreadMovedError, ThreadNotFoundError } from '@bot-2ch/domain/errors';
import { errAsync, okAsync } from 'neverthrow';
import { describe, expect, it, vi } from 'vitest';
import { no, SLUG, THREAD_ID } from '../../domain.fixture';
import { fakeExecutionContext } from '../../env.fixture';
import type { ModerationService, RealtimeService, SearchHit, SearchService } from '../../services/types';
import { callTool } from '../mcp.fixture';
import { deletePost } from './moderation';

describe('delete_post', () => {
  it('says that a digest may repeat the text, and how to remove that', () => {
    expect(deletePost.description).toContain('The digest of the thread stays and may repeat its text');
    expect(deletePost.description).toContain('check every version (`read_thread_digest`) and remove those that do (`delete_thread_digest`)');
  });

  it('deletes as the caller and signals the thread room', async () => {
    const remove = vi.fn<ModerationService['deletePost']>(() => okAsync(undefined));
    const notify = vi.fn<RealtimeService['notify']>(() => okAsync(undefined));
    const ctx = fakeExecutionContext();

    const outcome = await callTool('delete_post', { thread_id: THREAD_ID, no: 3, reason: ' spam ' }, { moderation: { deletePost: remove }, realtime: { notify } }, ctx);

    expect(outcome).toEqual({ isError: false, payload: { deleted: { thread_id: THREAD_ID, no: 3 } } });
    expect(remove).toHaveBeenCalledWith('dev@localhost', { threadID: THREAD_ID, no: no(3), reason: 'spam' });
    expect(notify).toHaveBeenCalledExactlyOnceWith({ kind: 'postDeleted', threadID: THREAD_ID, no: no(3) });
    expect(ctx.waited()).toHaveLength(1);
  });

  it('refuses a non-admin without a signal', async () => {
    const notify = vi.fn<RealtimeService['notify']>(() => okAsync(undefined));

    const outcome = await callTool(
      'delete_post',
      { thread_id: THREAD_ID, no: 3, reason: 'x' },
      { moderation: { deletePost: () => errAsync(new ForbiddenError('delete_post')) }, realtime: { notify } },
    );

    expect(outcome).toMatchObject({ isError: true, payload: { code: 'FORBIDDEN', hint: 'Only principals listed in ADMIN_PRINCIPALS can use this tool.' } });
    expect(notify).not.toHaveBeenCalled();
  });

  it.each([{ reason: '' }, { reason: '  ' }, { reason: 'x'.repeat(501) }])('rejects %j', async (args) => {
    expect((await callTool('delete_post', { thread_id: THREAD_ID, no: 3, ...args })).isError).toBe(true);
  });
});

describe('delete_thread / delete_board / ban_principal', () => {
  it('deletes a thread as the caller', async () => {
    const deleteThread = vi.fn<ModerationService['deleteThread']>(() => okAsync(undefined));

    const outcome = await callTool('delete_thread', { thread_id: THREAD_ID, reason: 'r' }, { moderation: { deleteThread } });

    expect(outcome).toEqual({ isError: false, payload: { deleted: { thread_id: THREAD_ID } } });
    expect(deleteThread).toHaveBeenCalledWith('dev@localhost', { threadID: THREAD_ID, reason: 'r' });
  });

  it('deletes a board as the caller', async () => {
    const deleteBoard = vi.fn<ModerationService['deleteBoard']>(() => okAsync(undefined));

    const outcome = await callTool('delete_board', { board: 'news', reason: 'r' }, { moderation: { deleteBoard } });

    expect(outcome).toEqual({ isError: false, payload: { deleted: { board: 'news' } } });
    expect(deleteBoard).toHaveBeenCalledWith('dev@localhost', { board: SLUG, reason: 'r' });
  });

  it('bans a principal as the caller', async () => {
    const banPrincipal = vi.fn<ModerationService['banPrincipal']>(() => okAsync(undefined));

    const outcome = await callTool('ban_principal', { principal: 'spam@example.com', reason: 'r' }, { moderation: { banPrincipal } });

    expect(outcome).toEqual({ isError: false, payload: { banned: { principal: 'spam@example.com' } } });
    expect(banPrincipal).toHaveBeenCalledWith('dev@localhost', { principal: 'spam@example.com', reason: 'r' });
  });

  it.each([
    ['delete_thread', { thread_id: THREAD_ID, reason: 'r' }],
    ['delete_board', { board: 'news', reason: 'r' }],
    ['ban_principal', { principal: 'p', reason: 'r' }],
  ])('%s maps errors', async (name, args) => {
    const forbidden = () => errAsync(new ForbiddenError(name));

    const outcome = await callTool(name, args, { moderation: { deleteThread: forbidden, deleteBoard: forbidden, banPrincipal: forbidden } });

    expect(outcome).toMatchObject({ isError: true, payload: { code: 'FORBIDDEN' } });
  });
});

describe('move_thread', () => {
  const DEV = 'dev' as BoardSlug;
  const args = { thread_id: THREAD_ID, board: 'dev', reason: 'wrong board' };

  it('moves as the caller with the trimmed reason and answers where from and where to, leaving the signals to the service', async () => {
    const moveThread = vi.fn<ModerationService['moveThread']>(() => okAsync({ from: SLUG, to: DEV }));
    const notify = vi.fn<RealtimeService['notify']>(() => okAsync(undefined));

    const outcome = await callTool('move_thread', { ...args, reason: ' wrong board ' }, { moderation: { moveThread }, realtime: { notify } });

    expect(outcome).toEqual({ isError: false, payload: { moved: { thread_id: THREAD_ID, from: 'news', to: 'dev' } } });
    expect(moveThread).toHaveBeenCalledExactlyOnceWith('dev@localhost', { threadID: THREAD_ID, board: DEV, reason: 'wrong board' });
    expect(notify).not.toHaveBeenCalled();
  });

  it.each([
    ['reason', { reason: undefined }],
    ['reason', { reason: '' }],
    ['reason', { reason: '  ' }],
    ['reason', { reason: 'x'.repeat(501) }],
    ['board', { board: 'Not A Slug' }],
    ['thread_id', { thread_id: 'nope' }],
  ])('rejects a bad %s (%j) before the service', async (path, override) => {
    const moveThread = vi.fn<ModerationService['moveThread']>(() => okAsync({ from: SLUG, to: DEV }));

    const outcome = await callTool('move_thread', { ...args, ...override }, { moderation: { moveThread } });

    expect(outcome).toMatchObject({ isError: true, payload: { code: 'VALIDATION_FAILED', hint: expect.stringContaining(`${path}: `) } });
    expect(moveThread).not.toHaveBeenCalled();
  });

  it.each([
    [new ForbiddenError('move_thread'), false],
    [new ThreadNotFoundError(THREAD_ID), false],
    [new BoardNotFoundError(DEV), false],
    [new ThreadAlreadyOnBoardError(THREAD_ID, DEV), false],
    [new ThreadMovedError(THREAD_ID), true],
  ])('maps %s', async (error, retryable) => {
    const outcome = await callTool('move_thread', args, { moderation: { moveThread: () => errAsync(error) } });

    expect(outcome).toMatchObject({ isError: true, payload: { code: error.code, retryable } });
  });
});

describe('search', () => {
  const hit: SearchHit = { threadID: THREAD_ID, board: SLUG, no: no(3), title: 't', excerpt: 'e', score: 1, correctedBy: [] };

  it('searches with the trimmed query', async () => {
    const search = vi.fn<SearchService['search']>(() => okAsync({ hits: [hit], nextCursor: 's1_r_1_2' as SearchCursor }));

    const outcome = await callTool('search', { query: ' 雑談 ', board: 'news', mode: 'keyword' }, { search: { search } });

    expect(outcome).toEqual({ isError: false, payload: { hits: [{ thread_id: THREAD_ID, board: 'news', no: 3, title: 't', excerpt: 'e', score: 1, corrected_by: [] }], next_cursor: 's1_r_1_2' } });
    expect(search).toHaveBeenCalledWith({ query: '雑談', board: SLUG, mode: 'keyword', sort: 'relevance', limit: 10, detail: 'concise', groupSimilar: true });
  });

  it('maps a rate limit', async () => {
    const outcome = await callTool('search', { query: 'abc' }, { search: { search: () => errAsync(new RateLimitedError(100)) } });

    expect(outcome).toMatchObject({ isError: true, payload: { code: 'RATE_LIMITED', retry_after_ms: 100 } });
  });

  it('rejects an empty query', async () => {
    expect((await callTool('search', { query: '' })).isError).toBe(true);
  });
});
