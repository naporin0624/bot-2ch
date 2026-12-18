import type { SearchCursor } from '@bot-2ch/domain/model';
import { ForbiddenError, RateLimitedError } from '@bot-2ch/domain/errors';
import { errAsync, okAsync } from 'neverthrow';
import { describe, expect, it, vi } from 'vitest';
import { no, SLUG, THREAD_ID } from '../../domain.fixture';
import { fakeExecutionContext } from '../../env.fixture';
import type { ModerationService, RealtimeService, SearchHit, SearchService } from '../../services/types';
import { callTool } from '../mcp.fixture';

describe('delete_post', () => {
  it('deletes as the caller and signals the thread room', async () => {
    const deletePost = vi.fn<ModerationService['deletePost']>(() => okAsync(undefined));
    const notify = vi.fn<RealtimeService['notify']>(() => okAsync(undefined));
    const ctx = fakeExecutionContext();

    const outcome = await callTool('delete_post', { thread_id: THREAD_ID, no: 3, reason: ' spam ' }, { moderation: { deletePost }, realtime: { notify } }, ctx);

    expect(outcome).toEqual({ isError: false, payload: { deleted: { thread_id: THREAD_ID, no: 3 } } });
    expect(deletePost).toHaveBeenCalledWith('dev@localhost', { threadID: THREAD_ID, no: no(3), reason: 'spam' });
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

describe('search', () => {
  const hit: SearchHit = { threadID: THREAD_ID, board: SLUG, no: no(3), title: 't', excerpt: 'e', score: 1 };

  it('searches with the trimmed query', async () => {
    const search = vi.fn<SearchService['search']>(() => okAsync({ hits: [hit], nextCursor: 's1_r_1_2' as SearchCursor }));

    const outcome = await callTool('search', { query: ' 雑談 ', board: 'news', mode: 'keyword' }, { search: { search } });

    expect(outcome).toEqual({ isError: false, payload: { hits: [{ thread_id: THREAD_ID, board: 'news', no: 3, title: 't', excerpt: 'e', score: 1 }], next_cursor: 's1_r_1_2' } });
    expect(search).toHaveBeenCalledWith({ query: '雑談', board: SLUG, mode: 'keyword', sort: 'relevance' });
  });

  it('maps a rate limit', async () => {
    const outcome = await callTool('search', { query: 'abc' }, { search: { search: () => errAsync(new RateLimitedError(100)) } });

    expect(outcome).toMatchObject({ isError: true, payload: { code: 'RATE_LIMITED', retry_after_ms: 100 } });
  });

  it('rejects an empty query', async () => {
    expect((await callTool('search', { query: '' })).isError).toBe(true);
  });
});
