import { UnauthorizedError } from '@bot-2ch/domain/errors';
import { errAsync, okAsync } from 'neverthrow';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp, type AppDeps } from '../../app';
import { quietDeps } from '../../app.fixture';
import { fakeEnv, fakeExecutionContext } from '../../env.fixture';
import { SEARCH_RETRY_AFTER_MS } from '../../middleware/search-limit';
import { fakeServices } from '../../services/fake.fixture';
import type { BoardService, SearchService } from '../../services/types';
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

const callAs = async (deps: AppDeps, env: Env, name: string, args: object) => {
  const search = vi.fn<SearchService['search']>(() => okAsync([]));
  const list = vi.fn<BoardService['list']>(() => okAsync({ items: [], nextCursor: null }));
  const res = await createApp(() => fakeServices({ search: { search }, board: { list } }), deps).request(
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
  return { isError: message.result?.isError === true, payload, search, list };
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
