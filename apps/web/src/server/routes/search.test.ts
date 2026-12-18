import { BoardNotFoundError, RateLimitedError } from '@bot-2ch/domain/errors';
import type { UpdatesCursor } from '@bot-2ch/domain/model';
import { errAsync, okAsync } from 'neverthrow';
import { describe, expect, it, vi } from 'vitest';
import { requestApp } from '../app.fixture';
import { no, SLUG, THREAD_ID } from '../domain.fixture';
import type { SearchHit, SearchService, ThreadService } from '../services/types';

const hit: SearchHit = { threadID: THREAD_ID, board: SLUG, no: no(3), title: '雑談スレ', excerpt: 'hello', score: 0.5 };

describe('GET /api/search', () => {
  it('searches with the trimmed query, board and mode', async () => {
    const search = vi.fn<SearchService['search']>(() => okAsync([hit]));

    const res = await requestApp('/api/search?q=%20hello%20&board=news&mode=keyword', { search: { search } });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ hits: [hit] });
    expect(search).toHaveBeenCalledWith({ query: 'hello', board: SLUG, mode: 'keyword' });
  });

  it('searches every board by default', async () => {
    const search = vi.fn<SearchService['search']>(() => okAsync([]));

    await requestApp('/api/search?q=abc', { search: { search } });

    expect(search).toHaveBeenCalledWith({ query: 'abc' });
  });

  it.each(['', '?q=', '?q=%20%20', `?q=${'x'.repeat(201)}`, '?q=abc&mode=fuzzy', '?q=abc&board=A'])('rejects %j', async (query) => {
    const res = await requestApp(`/api/search${query}`);

    expect(res.status).toBe(400);
  });

  it('accepts a query of exactly 200 characters', async () => {
    const res = await requestApp(`/api/search?q=${'x'.repeat(200)}`, { search: { search: () => okAsync([]) } });

    expect(res.status).toBe(200);
  });

  it('maps a rate limit to 429 with Retry-After', async () => {
    const res = await requestApp('/api/search?q=abc', { search: { search: () => errAsync(new RateLimitedError(1500)) } });

    expect(res.status).toBe(429);
    expect(res.headers.get('Retry-After')).toBe('2');
    expect(await res.json()).toEqual({ error: 'RATE_LIMITED' });
  });
});

describe('GET /api/updates', () => {
  const updates = { threads: [{ threadID: THREAD_ID, board: SLUG, title: '雑談スレ', lastNo: no(5), newCount: 2 }], nextSince: 'since-2' as UpdatesCursor };

  it('lists threads updated since the cursor', async () => {
    const spy = vi.fn<ThreadService['updates']>(() => okAsync(updates));

    const res = await requestApp('/api/updates?since=since-1&board=news', { thread: { updates: spy } });

    expect(await res.json()).toEqual(updates);
    expect(spy).toHaveBeenCalledWith({ since: 'since-1', board: SLUG });
  });

  it('maps BoardNotFoundError to 404', async () => {
    const res = await requestApp('/api/updates?board=news', { thread: { updates: (input) => errAsync(new BoardNotFoundError(input.board ?? SLUG)) } });

    expect(res.status).toBe(404);
  });
});
