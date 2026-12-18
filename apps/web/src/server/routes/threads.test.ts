import { PostNotFoundError, ThreadNotFoundError, ValidationError } from '@bot-2ch/domain/errors';
import { errAsync, okAsync } from 'neverthrow';
import { describe, expect, it, vi } from 'vitest';
import { requestApp } from '../app.fixture';
import { deletedPost, no, thread, THREAD_ID, visiblePost } from '../domain.fixture';
import type { PostService, ThreadService } from '../services/types';

const base = `/api/threads/${THREAD_ID}`;

describe('GET /api/threads/:id', () => {
  it('returns the thread', async () => {
    const get = vi.fn<ThreadService['get']>(() => okAsync(thread));

    const res = await requestApp(base, { thread: { get } });

    expect(await res.json()).toEqual(thread);
    expect(get).toHaveBeenCalledWith(THREAD_ID);
  });

  it('maps ThreadNotFoundError to 404', async () => {
    const res = await requestApp(base, { thread: { get: (id) => errAsync(new ThreadNotFoundError(id)) } });

    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: 'THREAD_NOT_FOUND' });
  });

  it('rejects an ID that is not a ULID', async () => {
    const res = await requestApp('/api/threads/abc');

    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ details: [{ path: 'id' }] });
  });
});

describe('GET /api/threads/:id/posts', () => {
  const read = () => vi.fn<ThreadService['read']>(() => okAsync({ thread, posts: [visiblePost, deletedPost], nextAfterNo: null, nextBeforeNo: null }));

  it('reads the closed range ?after&until', async () => {
    const spy = read();

    const res = await requestApp(`${base}/posts?after=1&until=5`, { thread: { read: spy } });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ thread, posts: [visiblePost, deletedPost], nextAfterNo: null, nextBeforeNo: null });
    expect(spy).toHaveBeenCalledWith({ threadID: THREAD_ID, window: { kind: 'after', after: no(1), until: no(5) }, maxChars: undefined, limit: undefined, order: 'asc' });
  });

  it.each([
    ['', { kind: 'after' }],
    ['?before=9', { kind: 'before', before: no(9) }],
    ['?around=9', { kind: 'around', around: no(9) }],
    ['?tail=1', { kind: 'tail' }],
    ['?tail=true', { kind: 'tail' }],
  ])('maps %j to the window %j', async (query, window) => {
    const spy = read();

    await requestApp(`${base}/posts${query}`, { thread: { read: spy } });

    expect(spy.mock.calls[0]?.[0].window).toEqual(window);
  });

  it('passes max_chars and limit', async () => {
    const spy = read();

    await requestApp(`${base}/posts?max_chars=500&limit=50`, { thread: { read: spy } });

    expect(spy).toHaveBeenCalledWith({ threadID: THREAD_ID, window: { kind: 'after' }, maxChars: 500, limit: 50, order: 'asc' });
  });

  it('passes order desc', async () => {
    const spy = read();

    await requestApp(`${base}/posts?order=desc&before=9`, { thread: { read: spy } });

    expect(spy).toHaveBeenCalledWith({ threadID: THREAD_ID, window: { kind: 'before', before: no(9) }, maxChars: undefined, limit: undefined, order: 'desc' });
  });

  it('rejects two windows at once without calling the service', async () => {
    const spy = read();

    const res = await requestApp(`${base}/posts?after=1&tail=1`, { thread: { read: spy } });

    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'VALIDATION_FAILED', details: [{ path: 'window', message: 'give only one of after/until, before, around, tail' }] });
    expect(spy).not.toHaveBeenCalled();
  });

  it.each(['after=0', 'until=1001', 'before=x', 'tail=yes', 'max_chars=0', 'limit=-1', 'limit=101', 'order=newest'])('rejects ?%s', async (query) => {
    const res = await requestApp(`${base}/posts?${query}`);

    expect(res.status).toBe(400);
  });

  it('passes a service validation error through as 400 with details', async () => {
    const res = await requestApp(`${base}/posts`, { thread: { read: () => errAsync(new ValidationError([{ path: 'limit', message: 'too many' }])) } });

    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'VALIDATION_FAILED', details: [{ path: 'limit', message: 'too many' }] });
  });
});

describe('GET /api/threads/:id/posts/:no', () => {
  it('returns one post', async () => {
    const get = vi.fn<PostService['get']>(() => okAsync(visiblePost));

    const res = await requestApp(`${base}/posts/1`, { post: { get } });

    expect(await res.json()).toEqual(visiblePost);
    expect(get).toHaveBeenCalledWith(THREAD_ID, no(1));
  });

  it('maps PostNotFoundError to 404', async () => {
    const res = await requestApp(`${base}/posts/7`, { post: { get: (id, n) => errAsync(new PostNotFoundError(id, n)) } });

    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: 'POST_NOT_FOUND' });
  });

  it('rejects a post number above 1000', async () => {
    const res = await requestApp(`${base}/posts/1001`);

    expect(res.status).toBe(400);
  });
});

describe('GET /api/threads/:id/posts/:no/chunk', () => {
  const chunk = { threadID: THREAD_ID, no: no(1), text: 'hel', offset: 0, totalChars: 9, nextOffset: 3 };

  it('reads a chunk from offset with length', async () => {
    const readChunk = vi.fn<PostService['readChunk']>(() => okAsync(chunk));

    const res = await requestApp(`${base}/posts/1/chunk?offset=0&length=3`, { post: { readChunk } });

    expect(await res.json()).toEqual(chunk);
    expect(readChunk).toHaveBeenCalledWith({ threadID: THREAD_ID, no: no(1), offset: 0, length: 3 });
  });

  it('reads from the start by default', async () => {
    const readChunk = vi.fn<PostService['readChunk']>(() => okAsync(chunk));

    await requestApp(`${base}/posts/1/chunk`, { post: { readChunk } });

    expect(readChunk).toHaveBeenCalledWith({ threadID: THREAD_ID, no: no(1) });
  });

  it('maps errors', async () => {
    const res = await requestApp(`${base}/posts/1/chunk`, { post: { readChunk: (input) => errAsync(new ThreadNotFoundError(input.threadID)) } });

    expect(res.status).toBe(404);
  });

  it('rejects a negative offset', async () => {
    const res = await requestApp(`${base}/posts/1/chunk?offset=-1`);

    expect(res.status).toBe(400);
  });
});
