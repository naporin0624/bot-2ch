import { okAsync } from 'neverthrow';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../app';
import { quietDeps } from '../app.fixture';
import { fakeEnv, fakeExecutionContext } from '../env.fixture';
import { fakeServices } from '../services/fake.fixture';
import type { SearchService } from '../services/types';
import { SEARCH_RETRY_AFTER_MS, searchLimitKey } from './search-limit';

const IP = '203.0.113.7';

type Limiter = { readonly limit: ReturnType<typeof vi.fn<RateLimit['limit']>> };
const limiter = (success: boolean): Limiter => ({ limit: vi.fn<RateLimit['limit']>(async () => ({ success })) });

const search = async (limit: RateLimit | undefined, headers: Record<string, string> = { 'cf-connecting-ip': IP }) => {
  const run = vi.fn<SearchService['search']>(() => okAsync([]));
  const env = fakeEnv({ ENVIRONMENT: 'development', ...(limit === undefined ? {} : { SEARCH_RATE_LIMITER: limit }) });
  const res = await createApp(() => fakeServices({ search: { search: run } }), quietDeps).request('/api/search?q=abc', { headers }, env, fakeExecutionContext());
  return { res, run };
};

afterEach(() => {
  vi.restoreAllMocks();
});

describe('searchLimitKey', () => {
  it.each([
    [IP, `search:ip:${IP}`],
    ['2001:db8::1', 'search:ip:2001:db8:0:0::/64'],
    ['2001:db8::ffff:1', 'search:ip:2001:db8:0:0::/64'],
    [undefined, undefined],
    ['', undefined],
  ])('%j → %j', (ip, key) => {
    expect(searchLimitKey(ip)).toBe(key);
  });
});

describe('GET /api/search: per-IP rate limit (design spec §6)', () => {
  it('searches while the client IP is under the limit, keyed by that IP', async () => {
    const limit = limiter(true);

    const { res, run } = await search(limit);

    expect(res.status).toBe(200);
    expect(limit.limit).toHaveBeenCalledExactlyOnceWith({ key: `search:ip:${IP}` });
    expect(run).toHaveBeenCalledOnce();
  });

  it('answers 429 RATE_LIMITED with Retry-After over the limit, without searching', async () => {
    const { res, run } = await search(limiter(false));

    expect(res.status).toBe(429);
    expect(await res.json()).toEqual({ error: 'RATE_LIMITED' });
    expect(res.headers.get('retry-after')).toBe(String(SEARCH_RETRY_AFTER_MS / 1000));
    expect(SEARCH_RETRY_AFTER_MS).toBe(60_000);
    expect(run).not.toHaveBeenCalled();
  });

  it('lets the search through when the binding is not configured (logged)', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    const { res, run } = await search(undefined);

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

    const { res } = await search(throwing);

    expect(res.status).toBe(200);
    expect(logged).toHaveBeenCalledOnce();
  });

  it('does not count a request without a client IP (in-process SSR)', async () => {
    const limit = limiter(false);

    const { res } = await search(limit, {});

    expect(res.status).toBe(200);
    expect(limit.limit).not.toHaveBeenCalled();
  });

  it('counts a request before validating it', async () => {
    const limit = limiter(false);
    const env = fakeEnv({ ENVIRONMENT: 'development', SEARCH_RATE_LIMITER: limit });

    const res = await createApp(() => fakeServices(), quietDeps).request('/api/search?q=', { headers: { 'cf-connecting-ip': IP } }, env, fakeExecutionContext());

    expect(res.status).toBe(429);
  });
});
