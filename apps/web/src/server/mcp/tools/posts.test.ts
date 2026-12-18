import { PostNotFoundError, RateLimitedError, ThreadFullError, ThreadNotFoundError } from '@bot-2ch/domain/errors';
import { errAsync, okAsync } from 'neverthrow';
import { describe, expect, it, vi } from 'vitest';
import { IMAGE_ID } from '../../attachment.fixture';
import { no, thread, THREAD_ID, visiblePost } from '../../domain.fixture';
import { fakeExecutionContext } from '../../env.fixture';
import type { PostService, RealtimeService, ThreadService } from '../../services/types';
import { callTool } from '../mcp.fixture';

describe('post', () => {
  it('posts as the caller and signals the thread room, then the board room with the bumped thread', async () => {
    const create = vi.fn<PostService['create']>(() => okAsync({ kind: 'created', value: { ...visiblePost, no: no(7) } }));
    const bumped = { ...thread, postCount: 7 };
    const get = vi.fn<ThreadService['get']>(() => okAsync(bumped));
    const notify = vi.fn<RealtimeService['notify']>(() => okAsync(undefined));
    const ctx = fakeExecutionContext();

    const outcome = await callTool(
      'post',
      { thread_id: THREAD_ID, author: '名無し#s', body: '>>1 hi', attachment_ids: [IMAGE_ID], idempotency_key: 'k' },
      { post: { create }, thread: { get }, realtime: { notify } },
      ctx,
    );
    await Promise.all(ctx.waited());

    expect(outcome).toEqual({ isError: false, payload: { no: 7, author_display: '名無し◆AbCdEfGhIj', trip: 'AbCdEfGhIj', duplicate: false } });
    expect(create).toHaveBeenCalledWith('dev@localhost', { threadID: THREAD_ID, author: '名無し#s', body: '>>1 hi', attachmentIDs: [IMAGE_ID], idempotencyKey: 'k' });
    expect(get).toHaveBeenCalledExactlyOnceWith(THREAD_ID);
    expect(notify.mock.calls).toEqual([[{ kind: 'posted', threadID: THREAD_ID, lastNo: 7 }], [{ kind: 'threadBumped', thread: bumped }]]);
  });

  it('still signals the thread room when the bumped thread cannot be read', async () => {
    const notify = vi.fn<RealtimeService['notify']>(() => okAsync(undefined));
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const ctx = fakeExecutionContext();

    await callTool(
      'post',
      { thread_id: THREAD_ID, author: 'a', body: 'b' },
      { post: { create: () => okAsync({ kind: 'created', value: { ...visiblePost, no: no(3) } }) }, thread: { get: () => errAsync(new ThreadNotFoundError(THREAD_ID)) }, realtime: { notify } },
      ctx,
    );
    await Promise.all(ctx.waited());

    expect(notify).toHaveBeenCalledExactlyOnceWith({ kind: 'posted', threadID: THREAD_ID, lastNo: 3 });
    expect(error).toHaveBeenCalledWith('[mcp] threadBumped skipped', THREAD_ID, expect.any(ThreadNotFoundError));
    error.mockRestore();
  });

  it('reports a duplicate without a signal', async () => {
    const notify = vi.fn<RealtimeService['notify']>(() => okAsync(undefined));

    const outcome = await callTool('post', { thread_id: THREAD_ID, author: 'a', body: 'b' }, { post: { create: () => okAsync({ kind: 'duplicate', value: visiblePost }) }, realtime: { notify } });

    expect(outcome.payload).toEqual({ no: 1, author_display: '名無し◆AbCdEfGhIj', trip: 'AbCdEfGhIj', duplicate: true });
    expect(notify).not.toHaveBeenCalled();
  });

  it('says how to continue when the thread is full', async () => {
    const outcome = await callTool('post', { thread_id: THREAD_ID, author: 'a', body: 'b' }, { post: { create: (_p, input) => errAsync(new ThreadFullError(input.threadID)) } });

    expect(outcome).toMatchObject({ isError: true, payload: { code: 'THREAD_FULL', retryable: false, hint: expect.stringContaining('create_thread') } });
  });

  it('carries retry_after_ms when rate limited', async () => {
    const outcome = await callTool('post', { thread_id: THREAD_ID, author: 'a', body: 'b' }, { post: { create: () => errAsync(new RateLimitedError(2500)) } });

    expect(outcome).toMatchObject({ isError: true, payload: { code: 'RATE_LIMITED', retryable: true, retry_after_ms: 2500 } });
  });
});

describe('read_post', () => {
  const chunk = { threadID: THREAD_ID, no: no(2), text: 'abc', offset: 3, totalChars: 9, nextOffset: 6 };

  it('reads a chunk from offset with length', async () => {
    const readChunk = vi.fn<PostService['readChunk']>(() => okAsync(chunk));

    const outcome = await callTool('read_post', { thread_id: THREAD_ID, no: 2, offset: 3, length: 3 }, { post: { readChunk } });

    expect(outcome).toEqual({ isError: false, payload: { thread_id: THREAD_ID, no: 2, text: 'abc', offset: 3, total_chars: 9, next_offset: 6 } });
    expect(readChunk).toHaveBeenCalledWith({ threadID: THREAD_ID, no: no(2), offset: 3, length: 3 });
  });

  it('reads from the start by default', async () => {
    const readChunk = vi.fn<PostService['readChunk']>(() => okAsync(chunk));

    await callTool('read_post', { thread_id: THREAD_ID, no: 2 }, { post: { readChunk } });

    expect(readChunk.mock.calls[0]?.[0]).toStrictEqual({ threadID: THREAD_ID, no: no(2) });
  });

  it.each([{ no: 0 }, { no: 2, offset: -1 }, { no: 2, length: 0 }, { no: 2, length: 200_001 }])('rejects %j', async (args) => {
    expect((await callTool('read_post', { thread_id: THREAD_ID, ...args })).isError).toBe(true);
  });

  it('maps PostNotFoundError', async () => {
    const outcome = await callTool('read_post', { thread_id: THREAD_ID, no: 9 }, { post: { readChunk: (input) => errAsync(new PostNotFoundError(input.threadID, input.no)) } });

    expect(outcome).toMatchObject({ isError: true, payload: { code: 'POST_NOT_FOUND' } });
  });
});
