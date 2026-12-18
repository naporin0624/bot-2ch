import { UnauthorizedError } from '@bot-2ch/domain/errors';
import { errAsync, okAsync } from 'neverthrow';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createInProcessApiFetch } from '../../features/api/server-fetch';
import { createApp, type AppDeps } from '../app';
import { quietDeps } from '../app.fixture';
import { fakeEnv, fakeExecutionContext } from '../env.fixture';
import { fakeServices } from '../services/fake.fixture';
import type { SearchService, ThreadService } from '../services/types';
import { SEARCH_RETRY_AFTER_MS } from './search-limit';

const JWT = 'header.payload.signature';
const ALICE = 'alice@example.com';

type Limiter = { readonly limit: ReturnType<typeof vi.fn<RateLimit['limit']>> };
const limiter = (success: boolean): Limiter => ({ limit: vi.fn<RateLimit['limit']>(async () => ({ success })) });

/** Access as production sees it: the token verifies to alice's email; anything else is refused. */
const productionDeps: AppDeps = {
  verifyAccessToken: (token) => (token === JWT ? okAsync({ email: ALICE }) : errAsync(new UnauthorizedError())),
  print: () => undefined,
  renderPage: quietDeps.renderPage,
};

const searchApp = (deps: AppDeps = quietDeps) => {
  const run = vi.fn<SearchService['search']>(() => okAsync({ hits: [], nextCursor: null }));
  return { app: createApp(() => fakeServices({ search: { search: run } }), deps), run };
};

const devSearch = async (limit: RateLimit | undefined) => {
  const { app, run } = searchApp();
  const env = fakeEnv({ ENVIRONMENT: 'development', ...(limit === undefined ? {} : { SEARCH_RATE_LIMITER: limit }) });
  const res = await app.request('/api/search?q=abc', {}, env, fakeExecutionContext());
  return { res, run };
};

afterEach(() => {
  vi.restoreAllMocks();
});

describe('GET /api/search: per-principal rate limit (design spec §6)', () => {
  it('keys a production search by the principal Access verified, whatever IP it came from', async () => {
    const limit = limiter(true);
    const { app, run } = searchApp(productionDeps);
    const env = fakeEnv({ SEARCH_RATE_LIMITER: limit });

    const first = await app.request('/api/search?q=abc', { headers: { 'cf-access-jwt-assertion': JWT, 'cf-connecting-ip': '2001:db8::1' } }, env, fakeExecutionContext());
    const second = await app.request('/api/search?q=abc', { headers: { 'cf-access-jwt-assertion': JWT, 'cf-connecting-ip': '2001:db8::2' } }, env, fakeExecutionContext());

    expect([first.status, second.status]).toEqual([200, 200]);
    expect(limit.limit.mock.calls).toEqual([[{ key: `search:${ALICE}` }], [{ key: `search:${ALICE}` }]]);
    expect(run).toHaveBeenCalledTimes(2);
  });

  it('counts an SSR search (in process, the page request carries only the Access JWT) for the same principal', async () => {
    const limit = limiter(true);
    const { app } = searchApp(productionDeps);
    const env = fakeEnv({ SEARCH_RATE_LIMITER: limit });
    const page = new Request('https://bbs.example/search?q=abc', { headers: { 'cf-access-jwt-assertion': JWT } });
    const apiFetch = createInProcessApiFetch(page, async (request) => app.fetch(request, env, fakeExecutionContext()));

    const res = await apiFetch('/api/search?q=abc');

    expect(res.status).toBe(200);
    expect(limit.limit).toHaveBeenCalledExactlyOnceWith({ key: `search:${ALICE}` });
  });

  it('spends the one shared development bucket in development (no IP needed)', async () => {
    const limit = limiter(true);

    const { res, run } = await devSearch(limit);

    expect(res.status).toBe(200);
    expect(limit.limit).toHaveBeenCalledExactlyOnceWith({ key: 'search:dev' });
    expect(run).toHaveBeenCalledOnce();
  });

  it('answers 429 RATE_LIMITED with Retry-After over the limit, without searching', async () => {
    const { res, run } = await devSearch(limiter(false));

    expect(res.status).toBe(429);
    expect(await res.json()).toEqual({ error: 'RATE_LIMITED' });
    expect(res.headers.get('retry-after')).toBe(String(SEARCH_RETRY_AFTER_MS / 1000));
    expect(SEARCH_RETRY_AFTER_MS).toBe(60_000);
    expect(run).not.toHaveBeenCalled();
  });

  it('lets the search through when the binding is not configured (logged)', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    const { res, run } = await devSearch(undefined);

    expect(res.status).toBe(200);
    expect(run).toHaveBeenCalledOnce();
    expect(logged).toHaveBeenCalledOnce();
  });

  it('lets the search through when the limiter throws (logged)', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const throwing = {
      limit: async () => {
        throw new Error('limiter down');
      },
    };

    const { res } = await devSearch(throwing);

    expect(res.status).toBe(200);
    expect(logged).toHaveBeenCalledOnce();
  });

  it('counts a request before validating it', async () => {
    const limit = limiter(false);
    const env = fakeEnv({ ENVIRONMENT: 'development', SEARCH_RATE_LIMITER: limit });

    const res = await createApp(() => fakeServices(), quietDeps).request('/api/search?q=', {}, env, fakeExecutionContext());

    expect(res.status).toBe(429);
  });
});

describe('GET /api/boards/:slug/threads?query=: a title query spends the same bucket', () => {
  const threadsApp = () => {
    const list = vi.fn<ThreadService['list']>(() => okAsync({ items: [], nextCursor: null }));
    return { app: createApp(() => fakeServices({ thread: { list } }), quietDeps), list };
  };
  const devEnv = (limit: RateLimit) => fakeEnv({ ENVIRONMENT: 'development', SEARCH_RATE_LIMITER: limit });

  it('refuses a title query over the limit without listing', async () => {
    const limit = limiter(false);
    const { app, list } = threadsApp();

    const res = await app.request('/api/boards/news/threads?query=abc', {}, devEnv(limit), fakeExecutionContext());

    expect(res.status).toBe(429);
    expect(limit.limit).toHaveBeenCalledExactlyOnceWith({ key: 'search:dev' });
    expect(list).not.toHaveBeenCalled();
  });

  it('spends one search for a title query under the limit', async () => {
    const limit = limiter(true);
    const { app, list } = threadsApp();

    const res = await app.request('/api/boards/news/threads?query=abc', {}, devEnv(limit), fakeExecutionContext());

    expect(res.status).toBe(200);
    expect(limit.limit).toHaveBeenCalledOnce();
    expect(list).toHaveBeenCalledOnce();
  });

  it.each([
    ['an empty query', '/api/boards/news/threads?query='],
    ['a blank query', '/api/boards/news/threads?query=%20%20'],
    ['a bad slug', '/api/boards/NOT%20A%20SLUG/threads?query=abc'],
    ['a bad limit', '/api/boards/news/threads?query=abc&limit=0'],
  ])('refuses %s with 400 before spending a search, as MCP does', async (_case, path) => {
    const limit = limiter(true);
    const { app, list } = threadsApp();

    const res = await app.request(path, {}, devEnv(limit), fakeExecutionContext());

    expect(res.status).toBe(400);
    expect(limit.limit).not.toHaveBeenCalled();
    expect(list).not.toHaveBeenCalled();
  });

  it('leaves the bucket alone without a query', async () => {
    const limit = limiter(false);
    const { app, list } = threadsApp();

    const res = await app.request('/api/boards/news/threads?sort=new', {}, devEnv(limit), fakeExecutionContext());

    expect(res.status).toBe(200);
    expect(limit.limit).not.toHaveBeenCalled();
    expect(list).toHaveBeenCalledOnce();
  });
});
