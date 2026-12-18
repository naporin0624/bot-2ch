import { ForbiddenError, RateLimitedError } from '@bot-2ch/domain/errors';
import { errAsync, okAsync } from 'neverthrow';
import { describe, expect, it, vi } from 'vitest';
import { requestApp } from '../app.fixture';
import { SLUG, THREAD_ID } from '../domain.fixture';
import type { RealtimeService } from '../services/types';

// Node cannot build a 101 response, so the fake upgrade answers 200.
const upgraded = () => new Response('upgraded', { status: 200 });

describe('GET /ws/*', () => {
  it('connects to the thread room with the raw request', async () => {
    const connect = vi.fn<RealtimeService['connect']>(() => okAsync(upgraded()));

    const res = await requestApp(`/ws/threads/${THREAD_ID}`, { realtime: { connect } }, { headers: { upgrade: 'websocket' } });

    expect(await res.text()).toBe('upgraded');
    expect(connect.mock.calls[0]?.[0]).toEqual({ kind: 'thread', threadID: THREAD_ID });
    expect(connect.mock.calls[0]?.[1].headers.get('upgrade')).toBe('websocket');
  });

  it('connects to the board room', async () => {
    const connect = vi.fn<RealtimeService['connect']>(() => okAsync(upgraded()));

    await requestApp('/ws/boards/news', { realtime: { connect } });

    expect(connect.mock.calls[0]?.[0]).toEqual({ kind: 'board', board: SLUG });
  });

  it('maps a refused Origin to 403', async () => {
    const res = await requestApp('/ws/boards/news', { realtime: { connect: () => errAsync(new ForbiddenError('origin')) } });

    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: 'FORBIDDEN' });
  });

  it('maps too many connections to 429 with Retry-After', async () => {
    const res = await requestApp('/ws/boards/news', { realtime: { connect: () => errAsync(new RateLimitedError(3000)) } });

    expect(res.status).toBe(429);
    expect(res.headers.get('Retry-After')).toBe('3');
  });

  it('maps an unwired realtime service to 503', async () => {
    const res = await requestApp('/ws/boards/news');

    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: 'REALTIME_UNAVAILABLE' });
  });

  it.each(['/ws/threads/abc', '/ws/boards/A'])('rejects %s', async (path) => {
    const res = await requestApp(path);

    expect(res.status).toBe(400);
  });
});
