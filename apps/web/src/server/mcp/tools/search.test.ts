import { UnauthorizedError } from '@bot-2ch/domain/errors';
import { errAsync, okAsync } from 'neverthrow';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp, type AppDeps } from '../../app';
import { quietDeps } from '../../app.fixture';
import { fakeEnv, fakeExecutionContext } from '../../env.fixture';
import { SEARCH_RETRY_AFTER_MS } from '../../middleware/search-limit';
import { fakeServices } from '../../services/fake.fixture';
import type { BoardService, SearchPage, SearchService, ThreadService } from '../../services/types';
import { encodeSearchCursor } from '@bot-2ch/domain/cursor';
import { no, SLUG, THREAD_ID } from '../../domain.fixture';
import { readRpc } from '../mcp.fixture';

// The MCP search tool spends the same per-principal SEARCH_RATE_LIMITER bucket as /api/search (design spec §6).

const JWT = 'header.payload.signature';
const ALICE = 'alice@example.com';

const productionDeps: AppDeps = {
  ...quietDeps,
  verifyAccessToken: (token) => (token === JWT ? okAsync({ email: ALICE }) : errAsync(new UnauthorizedError())),
};

type Limiter = { readonly limit: ReturnType<typeof vi.fn<RateLimit['limit']>> };
const limiter = (success: boolean): Limiter => ({ limit: vi.fn<RateLimit['limit']>(async () => ({ success })) });

const callAs = async (deps: AppDeps, env: Env, name: string, args: object, page: SearchPage = { hits: [], nextCursor: null }) => {
  const search = vi.fn<SearchService['search']>(() => okAsync(page));
  const list = vi.fn<BoardService['list']>(() => okAsync({ items: [], nextCursor: null }));
  const threads = vi.fn<ThreadService['list']>(() => okAsync({ items: [], nextCursor: null }));
  const res = await createApp(() => fakeServices({ search: { search }, board: { list }, thread: { list: threads }, threadDigest: { statusOf: () => okAsync(new Map()) } }), deps).request(
    '/mcp',
    {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'cf-access-jwt-assertion': JWT },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
    },
    env,
    fakeExecutionContext(),
  );
  const message = await readRpc(res);
  const payload: unknown = JSON.parse(message.result?.content?.[0]?.text ?? 'null');
  return { isError: message.result?.isError === true, payload, search, list, threads };
};

const devCall = async (limit: RateLimit | undefined) =>
  callAs(quietDeps, fakeEnv({ ENVIRONMENT: 'development', ...(limit === undefined ? {} : { SEARCH_RATE_LIMITER: limit }) }), 'search', { query: 'abc' });

afterEach(() => {
  vi.restoreAllMocks();
});

describe('search tool: per-principal rate limit', () => {
  it('spends the verified principal’s search bucket, the one /api/search spends', async () => {
    const limit = limiter(true);

    const { isError, search } = await callAs(productionDeps, fakeEnv({ SEARCH_RATE_LIMITER: limit }), 'search', { query: 'abc' });

    expect(isError).toBe(false);
    expect(limit.limit).toHaveBeenCalledExactlyOnceWith({ key: `search:${ALICE}` });
    expect(search).toHaveBeenCalledOnce();
  });

  it('answers RATE_LIMITED over the limit, without searching', async () => {
    const limit = limiter(false);

    const { isError, payload, search } = await devCall(limit);

    expect({ isError, payload }).toMatchObject({ isError: true, payload: { code: 'RATE_LIMITED', retry_after_ms: SEARCH_RETRY_AFTER_MS } });
    expect(limit.limit).toHaveBeenCalledExactlyOnceWith({ key: 'search:dev' });
    expect(search).not.toHaveBeenCalled();
  });

  it('leaves the bucket alone for any other tool', async () => {
    const limit = limiter(false);

    const { isError, list } = await callAs(quietDeps, fakeEnv({ ENVIRONMENT: 'development', SEARCH_RATE_LIMITER: limit }), 'list_boards', {});

    expect(isError).toBe(false);
    expect(list).toHaveBeenCalledOnce();
    expect(limit.limit).not.toHaveBeenCalled();
  });

  it('spends the bucket for a list_threads title query, and refuses over the limit', async () => {
    const limit = limiter(false);

    const { isError, payload, threads } = await callAs(quietDeps, fakeEnv({ ENVIRONMENT: 'development', SEARCH_RATE_LIMITER: limit }), 'list_threads', { board: 'news', query: 'abc' });

    expect({ isError, payload }).toMatchObject({ isError: true, payload: { code: 'RATE_LIMITED' } });
    expect(limit.limit).toHaveBeenCalledExactlyOnceWith({ key: 'search:dev' });
    expect(threads).not.toHaveBeenCalled();
  });

  it('leaves the bucket alone for list_threads without a query', async () => {
    const limit = limiter(false);

    const { isError, threads } = await callAs(quietDeps, fakeEnv({ ENVIRONMENT: 'development', SEARCH_RATE_LIMITER: limit }), 'list_threads', { board: 'news' });

    expect(isError).toBe(false);
    expect(threads).toHaveBeenCalledOnce();
    expect(limit.limit).not.toHaveBeenCalled();
  });

  it('lets the search through when the binding is not configured (logged)', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    const { isError, search } = await devCall(undefined);

    expect(isError).toBe(false);
    expect(search).toHaveBeenCalledOnce();
    expect(logged).toHaveBeenCalledOnce();
  });

  it('lets the search through when the limiter throws (logged)', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const throwing = {
      limit: async () => {
        throw new Error('limiter down');
      },
    };

    const { isError, search } = await devCall(throwing);

    expect(isError).toBe(false);
    expect(search).toHaveBeenCalledOnce();
    expect(logged).toHaveBeenCalledOnce();
  });
});

describe('search tool: arguments', () => {
  it('defaults to relevance and maps the filters', async () => {
    const thread = '01JFZ8Y3X5K7M9N0P1Q2R3S4TA';
    const cursor = encodeSearchCursor('old', { score: 0, seq: 3, ceiling: 0 });

    const plain = await callAs(quietDeps, fakeEnv({ ENVIRONMENT: 'development', SEARCH_RATE_LIMITER: limiter(true) }), 'search', { query: 'abc' });
    const full = await callAs(quietDeps, fakeEnv({ ENVIRONMENT: 'development', SEARCH_RATE_LIMITER: limiter(true) }), 'search', {
      query: 'abc',
      board: 'news',
      mode: 'keyword',
      sort: 'old',
      limit: 5,
      cursor,
      thread_id: thread,
      trip: 'AbCdEfGh_-',
    });

    expect(plain.payload).toEqual({ hits: [], next_cursor: null });
    expect(plain.search).toHaveBeenCalledWith({ query: 'abc', sort: 'relevance', limit: 10, detail: 'concise', groupSimilar: true });
    expect(full.search).toHaveBeenCalledWith({
      query: 'abc',
      board: 'news',
      mode: 'keyword',
      sort: 'old',
      groupSimilar: true,
      detail: 'concise',
      limit: 5,
      cursor,
      threadID: thread,
      trip: 'AbCdEfGh_-',
    });
  });

  it('maps the date, name and attachment filters, and says where a cut short query started', async () => {
    const env = () => fakeEnv({ ENVIRONMENT: 'development', SEARCH_RATE_LIMITER: limiter(true) });
    const filters = { from_time: '2026-12-01t00:00:00+09:00', to_time: '2026-12-02T00:00:00Z', author_name: ' bot ', has_attachment: true, url_domain: 'Example.com' };

    const { search } = await callAs(quietDeps, env(), 'search', { query: 'abc', ...filters });
    const cut = await callAs(quietDeps, env(), 'search', { query: '猫' }, { hits: [], nextCursor: null, searchedFrom: Date.UTC(2026, 11, 1) });

    expect(search).toHaveBeenCalledWith({
      query: 'abc',
      sort: 'relevance',
      limit: 10,
      detail: 'concise',
      groupSimilar: true,
      from: Date.UTC(2026, 10, 30, 15),
      to: Date.UTC(2026, 11, 2),
      authorName: 'bot',
      hasAttachment: true,
      url: { kind: 'domain', domain: 'example.com' },
    });
    expect(cut.payload).toEqual({ hits: [], next_cursor: null, searched_from: '2026-12-01T09:00:00.000+09:00' });
  });

  it('maps the boards and trips to exclude', async () => {
    const { search } = await callAs(quietDeps, fakeEnv({ ENVIRONMENT: 'development', SEARCH_RATE_LIMITER: limiter(true) }), 'search', {
      query: 'abc',
      exclude_board: ['news'],
      exclude_trip: ['AbCdEfGh_-'],
    });

    expect(search).toHaveBeenCalledExactlyOnceWith({ query: 'abc', sort: 'relevance', limit: 10, detail: 'concise', groupSimilar: true, excludeBoards: ['news'], excludeTrips: ['AbCdEfGh_-'] });
  });

  it('passes context on and answers the posts around each hit', async () => {
    const hit = { threadID: THREAD_ID, board: SLUG, no: no(2), title: 't', excerpt: 'abc', score: 1, correctedBy: [] };
    const context = [{ no: no(1), author: { name: 'bot', trip: null }, excerpt: 'before', createdAt: Date.UTC(2026, 11, 1) }];

    const { payload, search } = await callAs(
      quietDeps,
      fakeEnv({ ENVIRONMENT: 'development', SEARCH_RATE_LIMITER: limiter(true) }),
      'search',
      { query: 'abc', context: 3 },
      { hits: [{ ...hit, context }], nextCursor: null },
    );

    expect(search).toHaveBeenCalledExactlyOnceWith({ query: 'abc', sort: 'relevance', limit: 10, detail: 'concise', groupSimilar: true, context: 3 });
    expect(payload).toMatchObject({ hits: [{ no: 2, context: [{ no: 1, author_display: 'bot', trip: null, excerpt: 'before', created_at: '2026-12-01T09:00:00.000+09:00' }] }] });
  });

  it('answers `ids` as one line per hit, and names what corrects or repeats it', async () => {
    const found = { threadID: THREAD_ID, board: SLUG, no: no(2), title: 't', excerpt: 'abc', score: 1, correctedBy: [], author: { name: 'bot', trip: null }, createdAt: Date.UTC(2026, 11, 1) };
    const marked = { ...found, no: no(3), correctedBy: [no(5)], similar: [no(4)], context: [{ no: no(1), author: { name: 'b', trip: null }, excerpt: 'before', createdAt: Date.UTC(2026, 11, 1) }] };

    const { payload, search } = await callAs(
      quietDeps,
      fakeEnv({ ENVIRONMENT: 'development', SEARCH_RATE_LIMITER: limiter(true) }),
      'search',
      { query: 'abc', detail: 'ids', limit: 2 },
      { hits: [found, marked], nextCursor: null },
    );

    expect(search).toHaveBeenCalledExactlyOnceWith({ query: 'abc', sort: 'relevance', limit: 2, detail: 'ids', groupSimilar: true });
    const line = { thread_id: THREAD_ID, no: 2, title: 't', author_display: 'bot', created_at: '2026-12-01T09:00:00.000+09:00', line: 'abc' };
    expect(payload).toStrictEqual({
      hits: [
        line,
        {
          ...line,
          no: 3,
          corrected_by: [5],
          similar: { count: 1, nos: [4] },
          context: [{ no: 1, author_display: 'b', trip: null, excerpt: 'before', created_at: '2026-12-01T09:00:00.000+09:00' }],
        },
      ],
      next_cursor: null,
    });
  });

  it('leaves the author out of a line whose post went away meanwhile', async () => {
    const { payload } = await callAs(
      quietDeps,
      fakeEnv({ ENVIRONMENT: 'development', SEARCH_RATE_LIMITER: limiter(true) }),
      'search',
      { query: 'abc', detail: 'ids' },
      { hits: [{ threadID: THREAD_ID, board: SLUG, no: no(2), title: 't', excerpt: 'abc', score: 1, correctedBy: [] }], nextCursor: null },
    );

    expect(payload).toStrictEqual({ hits: [{ thread_id: THREAD_ID, no: 2, title: 't', line: 'abc' }], next_cursor: null });
  });

  it.each([
    { detail: 'full' },
    { sort: 'score' },
    { context: 0 },
    { context: 4 },
    { context: 1.5 },
    { limit: 101 },
    { trip: '◆x' },
    { board: 'news', exclude_board: ['dev'] },
    { trip: 'AbCdEfGh_-', exclude_trip: ['AbCdEfGhI0'] },
    { thread_id: 'x' },
    { from_time: '2026-12-02T00:00:00Z', to_time: '2026-12-01T00:00:00Z' },
    { author_name: 'bot#secret' },
    { has_attachment: 'true' },
  ])('rejects %j', async (args) => {
    const { isError, payload, search } = await callAs(quietDeps, fakeEnv({ ENVIRONMENT: 'development', SEARCH_RATE_LIMITER: limiter(true) }), 'search', { query: 'abc', ...args });

    expect({ isError, payload }).toMatchObject({ isError: true, payload: { code: 'VALIDATION_FAILED' } });
    expect(search).not.toHaveBeenCalled();
  });
});
