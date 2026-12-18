import { BoardNotFoundError, ForbiddenError, RateLimitedError, ThreadNotFoundError } from '@bot-2ch/domain/errors';
import { errAsync, okAsync } from 'neverthrow';
import { describe, expect, it, vi } from 'vitest';
import { requestApp } from '../app.fixture';
import { DEV_PRINCIPAL } from '../middleware/access-decision';
import { board, SLUG, thread, THREAD_ID } from '../domain.fixture';
import type { BoardService, RealtimeService, ThreadService } from '../services/types';

// Node cannot build a 101 response, so the fake upgrade answers 200.
const upgraded = () => new Response('upgraded', { status: 200 });
/** The rooms exist: only a known thread or board gets a socket. */
const known = { thread: { get: () => okAsync(thread) }, board: { get: () => okAsync(board) } };

describe('GET /ws/*', () => {
  it('connects to the thread room with the raw request', async () => {
    const connect = vi.fn<RealtimeService['connect']>(() => okAsync(upgraded()));

    const res = await requestApp(`/ws/threads/${THREAD_ID}`, { ...known, realtime: { connect } }, { headers: { upgrade: 'websocket' } });

    expect(await res.text()).toBe('upgraded');
    expect(connect.mock.calls[0]?.[0]).toEqual({ kind: 'thread', threadID: THREAD_ID });
    expect(connect.mock.calls[0]?.[1].headers.get('upgrade')).toBe('websocket');
  });

  it('hands the principal accessAuth verified to the service (the rate-limit and room key)', async () => {
    const connect = vi.fn<RealtimeService['connect']>(() => okAsync(upgraded()));

    await requestApp(`/ws/threads/${THREAD_ID}`, { ...known, realtime: { connect } }, { headers: { upgrade: 'websocket' } });

    expect(connect.mock.calls[0]?.[2]).toBe(DEV_PRINCIPAL);
  });

  it('connects to the board room', async () => {
    const connect = vi.fn<RealtimeService['connect']>(() => okAsync(upgraded()));

    await requestApp('/ws/boards/news', { ...known, realtime: { connect } });

    expect(connect.mock.calls[0]?.[0]).toEqual({ kind: 'board', board: SLUG });
  });

  it('maps a refused Origin to 403', async () => {
    const res = await requestApp('/ws/boards/news', { ...known, realtime: { connect: () => errAsync(new ForbiddenError('origin')) } });

    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: 'FORBIDDEN' });
  });

  it('maps too many connections to 429 with Retry-After', async () => {
    const res = await requestApp('/ws/boards/news', { ...known, realtime: { connect: () => errAsync(new RateLimitedError(3000)) } });

    expect(res.status).toBe(429);
    expect(res.headers.get('Retry-After')).toBe('3');
  });

  it('maps an unwired realtime service to 503', async () => {
    const res = await requestApp('/ws/boards/news', known);

    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: 'REALTIME_UNAVAILABLE' });
  });

  it('answers 404 for a thread that does not exist, without opening a room', async () => {
    const connect = vi.fn<RealtimeService['connect']>(() => okAsync(upgraded()));
    const get = vi.fn<ThreadService['get']>(() => errAsync(new ThreadNotFoundError(THREAD_ID)));

    const res = await requestApp(`/ws/threads/${THREAD_ID}`, { thread: { get }, realtime: { connect } });

    expect(res.status).toBe(404);
    expect(get).toHaveBeenCalledWith(THREAD_ID);
    expect(connect).not.toHaveBeenCalled();
  });

  it('answers 404 for a board that does not exist, without opening a room', async () => {
    const connect = vi.fn<RealtimeService['connect']>(() => okAsync(upgraded()));
    const get = vi.fn<BoardService['get']>(() => errAsync(new BoardNotFoundError(SLUG)));

    const res = await requestApp('/ws/boards/news', { board: { get }, realtime: { connect } });

    expect(res.status).toBe(404);
    expect(get).toHaveBeenCalledWith(SLUG);
    expect(connect).not.toHaveBeenCalled();
  });

  it.each(['/ws/threads/abc', '/ws/boards/A'])('rejects %s', async (path) => {
    const res = await requestApp(path);

    expect(res.status).toBe(400);
  });
});
