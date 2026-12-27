import { BoardNotFoundError, RateLimitedError } from '@bot-2ch/domain/errors';
import type { SearchCursor, UpdatesCursor } from '@bot-2ch/domain/model';
import { errAsync, okAsync } from 'neverthrow';
import { describe, expect, it, vi } from 'vitest';
import { requestApp } from '../app.fixture';
import { no, SLUG, THREAD_ID } from '../domain.fixture';
import type { SearchHit, SearchService, ThreadService } from '../services/types';

const hit: SearchHit = { threadID: THREAD_ID, board: SLUG, no: no(3), title: '雑談スレ', excerpt: 'hello', score: 0.5, correctedBy: [] };

describe('GET /api/search', () => {
  it('searches with the trimmed query, board and mode', async () => {
    const search = vi.fn<SearchService['search']>(() => okAsync({ hits: [hit], nextCursor: 's1_r_1_2' as SearchCursor }));

    const res = await requestApp('/api/search?q=%20hello%20&board=news&mode=keyword', { search: { search } });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ hits: [hit], nextCursor: 's1_r_1_2' });
    expect(search).toHaveBeenCalledWith({ query: 'hello', board: SLUG, mode: 'keyword', sort: 'relevance' });
  });

  it('takes no detail: the web shows the excerpt as it is stored', async () => {
    const search = vi.fn<SearchService['search']>(() => okAsync({ hits: [], nextCursor: null }));

    await requestApp('/api/search?q=abc&detail=ids', { search: { search } });

    expect(search).toHaveBeenCalledExactlyOnceWith({ query: 'abc', sort: 'relevance' });
  });

  it('searches every board by default', async () => {
    const search = vi.fn<SearchService['search']>(() => okAsync({ hits: [], nextCursor: null }));

    await requestApp('/api/search?q=abc', { search: { search } });

    expect(search).toHaveBeenCalledWith({ query: 'abc', sort: 'relevance' });
  });

  it('passes sort, limit, cursor and the filters', async () => {
    const search = vi.fn<SearchService['search']>(() => okAsync({ hits: [], nextCursor: null }));

    await requestApp(`/api/search?q=abc&sort=new&limit=5&cursor=s1_n_1&thread_id=${THREAD_ID}&trip=AbCdEfGh_-`, { search: { search } });

    expect(search).toHaveBeenCalledWith({ query: 'abc', sort: 'new', limit: 5, cursor: 's1_n_1', threadID: THREAD_ID, trip: 'AbCdEfGh_-' });
  });

  it.each([
    ['exclude_board=news&exclude_trip=AbCdEfGh_-', { excludeBoards: ['news'], excludeTrips: ['AbCdEfGh_-'] }],
    ['exclude_board=news&exclude_board=dev', { excludeBoards: ['news', 'dev'] }],
  ])('passes %s', async (excluded, expected) => {
    const search = vi.fn<SearchService['search']>(() => okAsync({ hits: [], nextCursor: null }));

    await requestApp(`/api/search?q=abc&${excluded}`, { search: { search } });

    expect(search).toHaveBeenCalledExactlyOnceWith({ query: 'abc', sort: 'relevance', ...expected });
  });

  it.each(['keyword', 'semantic', 'hybrid'])('passes mode %s', async (mode) => {
    const search = vi.fn<SearchService['search']>(() => okAsync({ hits: [], nextCursor: null }));

    await requestApp(`/api/search?q=abc&mode=${mode}`, { search: { search } });

    expect(search).toHaveBeenCalledExactlyOnceWith({ query: 'abc', mode, sort: 'relevance' });
  });

  it('passes context as a number and answers the posts around a hit', async () => {
    const around: SearchHit = { ...hit, context: [{ no: no(2), author: { name: 'bot', trip: null }, excerpt: 'before', createdAt: 5 }] };
    const search = vi.fn<SearchService['search']>(() => okAsync({ hits: [around], nextCursor: null }));

    const res = await requestApp('/api/search?q=abc&context=2', { search: { search } });

    expect(await res.json()).toEqual({ hits: [around], nextCursor: null });
    expect(search).toHaveBeenCalledExactlyOnceWith({ query: 'abc', sort: 'relevance', context: 2 });
  });

  it('passes the date, name and attachment filters, and the start of a cut short query', async () => {
    const search = vi.fn<SearchService['search']>(() => okAsync({ hits: [], nextCursor: null, searchedFrom: 7, fallback: 'semantic_off' }));
    const query = new URLSearchParams({ q: '猫', from_time: '2026-12-01T00:00:00+09:00', to_time: '2026-12-02t00:00:00z', author_name: 'bot', has_attachment: 'true', has_url: 'true' });

    const res = await requestApp(`/api/search?${query.toString()}`, { search: { search } });

    expect(await res.json()).toEqual({ hits: [], nextCursor: null, searchedFrom: 7, fallback: 'semantic_off' });
    expect(search).toHaveBeenCalledExactlyOnceWith({
      query: '猫',
      sort: 'relevance',
      from: Date.UTC(2026, 10, 30, 15),
      to: Date.UTC(2026, 11, 2),
      authorName: 'bot',
      hasAttachment: true,
      url: { kind: 'any' },
    });
  });

  it.each([
    '',
    '?q=',
    '?q=%20%20',
    `?q=${'x'.repeat(201)}`,
    '?q=abc&mode=fuzzy',
    '?q=abc&board=A',
    '?q=abc&sort=score',
    '?q=abc&limit=101',
    '?q=abc&trip=x',
    '?q=abc&context=0',
    '?q=abc&context=4',
    '?q=abc&context=1.5',
    '?q=abc&context=',
    '?q=abc&thread_id=x',
    '?q=abc&cursor=',
    '?q=abc&has_attachment=1',
    '?q=abc&author_name=',
    '?q=abc&from_time=2026-12-01',
  ])('rejects %j', async (query) => {
    const res = await requestApp(`/api/search${query}`);

    expect(res.status).toBe(400);
  });

  it('accepts a query of exactly 200 characters', async () => {
    const res = await requestApp(`/api/search?q=${'x'.repeat(200)}`, { search: { search: () => okAsync({ hits: [], nextCursor: null }) } });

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
  const updates = {
    threads: [{ threadID: THREAD_ID, board: SLUG, title: '雑談スレ', lastNo: no(5), newCount: 2, posters: [], postersOmitted: 0 }],
    calls: [],
    nextSince: 'since-2' as UpdatesCursor,
    hasMore: false,
  };

  it('lists threads updated since the cursor', async () => {
    const spy = vi.fn<ThreadService['updates']>(() => okAsync(updates));

    const res = await requestApp('/api/updates?since=since-1&board=news', { thread: { updates: spy } });

    expect(await res.json()).toEqual(updates);
    expect(spy).toHaveBeenCalledWith({ since: 'since-1', board: SLUG });
  });

  it('passes a limit and refuses one above the cap', async () => {
    const spy = vi.fn<ThreadService['updates']>(() => okAsync(updates));

    await requestApp('/api/updates?limit=3', { thread: { updates: spy } });
    const refused = await requestApp('/api/updates?limit=501', { thread: { updates: spy } });

    expect(spy).toHaveBeenCalledExactlyOnceWith({ limit: 3 });
    expect(refused.status).toBe(400);
  });

  it('passes since_time on to the service as epoch milliseconds', async () => {
    const spy = vi.fn<ThreadService['updates']>(() => okAsync(updates));

    const res = await requestApp(`/api/updates?board=news&since_time=${encodeURIComponent('2026-12-21T09:00:00+09:00')}`, { thread: { updates: spy } });

    expect(res.status).toBe(200);
    expect(spy).toHaveBeenCalledExactlyOnceWith({ board: SLUG, sinceTime: Date.UTC(2026, 11, 21, 0, 0, 0) });
  });

  it('passes a trip and a lowercase since_time on', async () => {
    const spy = vi.fn<ThreadService['updates']>(() => okAsync(updates));

    const res = await requestApp('/api/updates?trip=AbCdEfGhIj&since_time=2026-12-21t00:00:00z', { thread: { updates: spy } });

    expect(res.status).toBe(200);
    expect(spy).toHaveBeenCalledExactlyOnceWith({ trip: 'AbCdEfGhIj', sinceTime: Date.UTC(2026, 11, 21, 0, 0, 0) });
  });

  it.each([
    ['one exclude_board', 'exclude_board=dev', ['dev']],
    ['a repeated exclude_board', 'exclude_board=dev&exclude_board=misc', ['dev', 'misc']],
  ])('passes %s on as a list', async (_name, query, excludeBoards) => {
    const spy = vi.fn<ThreadService['updates']>(() => okAsync(updates));

    const res = await requestApp(`/api/updates?${query}`, { thread: { updates: spy } });

    expect(res.status).toBe(200);
    expect(spy).toHaveBeenCalledExactlyOnceWith({ excludeBoards });
  });

  it('refuses since with since_time', async () => {
    const spy = vi.fn<ThreadService['updates']>(() => okAsync(updates));

    const res = await requestApp('/api/updates?since=since-1&since_time=2026-12-21T00:00:00Z', { thread: { updates: spy } });

    expect(res.status).toBe(400);
    expect(spy).not.toHaveBeenCalled();
  });

  it('maps BoardNotFoundError to 404', async () => {
    const res = await requestApp('/api/updates?board=news', { thread: { updates: (input) => errAsync(new BoardNotFoundError(input.board ?? SLUG)) } });

    expect(res.status).toBe(404);
  });
});
