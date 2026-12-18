import { QueryClient } from '@tanstack/react-query';
import { describe, expect, it, vi } from 'vitest';
import { type ApiFetch, createApiClient } from './client';
import { loadHome, loadHot } from './page-blocks';
import { boardActivityQueryOptions, hotQueryOptions } from './social';

const urlText = (input: RequestInfo | URL): string => (input instanceof Request ? input.url : String(input));

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

/** /api/hot and /api/activity/boards answer `hot` / `activity`. */
const setup = (hot: () => Response, activity: () => Response) => {
  const fetch = vi.fn<ApiFetch>(async (input) => (urlText(input).startsWith('/api/hot') ? hot() : activity()));
  return { api: createApiClient(fetch), queryClient: new QueryClient({ defaultOptions: { queries: { retry: false } } }) };
};

const ok = () => json({ window: '24h', threads: [] });
const boards = () => json({ boards: [] });
const failing = () => json({ error: 'STORAGE_UNAVAILABLE' }, 503);
const limited = () => json({ error: 'RATE_LIMITED' }, 429);

describe('page loaders: a failed block is left to its own QueryBoundary', () => {
  it.each<[string, () => Response, () => Response, boolean, boolean]>([
    ['both blocks load', ok, boards, true, true],
    ['the hot ranking fails (a missing index, D1 down)', failing, boards, false, true],
    ['the board activity fails', ok, failing, true, false],
    ['both fail', limited, failing, false, false],
  ])('/ when %s', async (_name, hot, activity, hotLoaded, activityLoaded) => {
    const { api, queryClient } = setup(hot, activity);

    await expect(loadHome({ queryClient, api })).resolves.toBeUndefined();

    expect(queryClient.getQueryData(hotQueryOptions(api, { window: '24h', limit: 10 }).queryKey) !== undefined).toBe(hotLoaded);
    expect(queryClient.getQueryData(boardActivityQueryOptions(api).queryKey) !== undefined).toBe(activityLoaded);
  });

  it.each<[string, () => Response, () => Response]>([
    ['a title query over the search rate limit', limited, boards],
    ['the board list for the select failing', ok, failing],
  ])('/hot with %s', async (_name, hot, activity) => {
    const { api, queryClient } = setup(hot, activity);

    await expect(loadHot({ queryClient, api }, { window: '24h', query: 'abc' })).resolves.toBeUndefined();
  });
});
