import { QueryClient } from '@tanstack/react-query';
import { describe, expect, it, vi } from 'vitest';
import { type ApiFetch, createApiClient } from './client';
import { loadBoardChoices, loadHome, loadHot, loadShared } from './page-blocks';
import { sharesQueryOptions, topicsQueryOptions } from './queries';
import { type HotParams, boardActivityQueryOptions, hotQueryOptions } from './social';

const urlText = (input: RequestInfo | URL): string => (input instanceof Request ? input.url : String(input));

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

/** /api/hot, /api/topics and /api/activity/boards answer `hot` / `topics` / `activity`. */
const setup = (hot: () => Response, activity: () => Response, topics: () => Response = noTopics) => {
  const fetch = vi.fn<ApiFetch>(async (input) => {
    if (urlText(input).startsWith('/api/topics')) return topics();
    return urlText(input).startsWith('/api/hot') ? hot() : activity();
  });
  return { api: createApiClient(fetch), queryClient: new QueryClient({ defaultOptions: { queries: { retry: false } } }) };
};

const ok = () => json({ window: '24h', sort: 'momentum', threads: [], nextCursor: null });
const boards = () => json({ boards: [] });
const noTopics = () => json({ now: 1, topics: [] });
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

    await expect(loadHome({ queryClient, api, preload: false }, 'latest')).resolves.toBeUndefined();

    expect(queryClient.getQueryData(hotQueryOptions(api, { window: '24h', sort: 'latest', limit: 10 }).queryKey) !== undefined).toBe(hotLoaded);
    expect(queryClient.getQueryData(boardActivityQueryOptions(api).queryKey) !== undefined).toBe(activityLoaded);
  });

  it.each<[string, () => Response, () => Response, boolean]>([
    ['the topics load', ok, noTopics, true],
    ['the topics fail', ok, failing, false],
    ['the other blocks fail', failing, noTopics, true],
  ])('/ when %s', async (_name, hot, topics, topicsLoaded) => {
    const { api, queryClient } = setup(hot, boards, topics);

    await expect(loadHome({ queryClient, api, preload: false }, 'latest')).resolves.toBeUndefined();

    expect(queryClient.getQueryData(topicsQueryOptions(api).queryKey) !== undefined).toBe(topicsLoaded);
    expect(queryClient.getQueryData(boardActivityQueryOptions(api).queryKey) !== undefined).toBe(true);
  });

  it('forgets the failed topics of a preload of /', async () => {
    const { api, queryClient } = setup(ok, boards, failing);

    await loadHome({ queryClient, api, preload: true }, 'latest');

    expect(queryClient.getQueryState(topicsQueryOptions(api).queryKey)).toBeUndefined();
  });

  it.each<[string, () => Response, () => Response]>([
    ['a title query over the search rate limit', limited, boards],
    ['the board list for the select failing', ok, failing],
  ])('/hot with %s', async (_name, hot, activity) => {
    const { api, queryClient } = setup(hot, activity);

    await expect(loadHot({ queryClient, api, preload: false }, { window: '24h', sort: 'momentum', query: 'abc' })).resolves.toBeUndefined();
  });
});

describe('page loaders wait for every block (SSR renders from the warmed cache)', () => {
  /** /api/hot, /api/topics or /api/activity/boards stays unanswered until `release` is called. */
  const holding = (held: string) => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const fetch = vi.fn<ApiFetch>(async (input) => {
      const url = urlText(input);
      if (url.startsWith(held)) await gate;
      if (url.startsWith('/api/topics')) return noTopics();
      return url.startsWith('/api/hot') ? ok() : boards();
    });
    return { api: createApiClient(fetch), queryClient: new QueryClient(), release: () => release() };
  };

  const settledBeforeRelease = async (load: Promise<void>, release: () => void): Promise<boolean> => {
    let settled = false;
    const track = async () => {
      await load;
      settled = true;
    };
    const tracked = track();
    for (let i = 0; i < 20; i += 1) await Promise.resolve();
    const early = settled;
    release();
    await tracked;
    return early;
  };

  it.each<[string, string, (context: { queryClient: QueryClient; api: ReturnType<typeof createApiClient>; preload: boolean }) => Promise<void>]>([
    ['/ waits for the board activity', '/api/activity', async (context) => loadHome(context, 'momentum')],
    ['/ waits for the hot ranking', '/api/hot', async (context) => loadHome(context, 'momentum')],
    ['/ waits for the current topics, so SSR has the list', '/api/topics', async (context) => loadHome(context, 'momentum')],
    ['/hot waits for the hot ranking', '/api/hot', async (context) => loadHot(context, { window: '24h', sort: 'momentum' })],
    ['/hot waits for the board select', '/api/activity', async (context) => loadHot(context, { window: '24h', sort: 'momentum' })],
    ['/hot with a keyword it cannot send waits for the board select', '/api/activity', async (context) => loadBoardChoices(context)],
  ])('%s', async (_name, held, load) => {
    const { api, queryClient, release } = holding(held);

    expect(await settledBeforeRelease(load({ queryClient, api, preload: false }), release)).toBe(false);
  });
});

describe('a page read again after a failed visit', () => {
  const HOT = { window: '24h', sort: 'momentum' } as const;

  it.each<[string, HotParams, (context: Parameters<typeof loadHome>[0]) => Promise<void>]>([
    ['/', { ...HOT, limit: 10 }, async (context) => loadHome(context, 'momentum')],
    ['/hot', HOT, async (context) => loadHot(context, HOT)],
  ])('%s has no block left on its old failure once the loader has started', async (_path, params, load) => {
    const { api, queryClient } = setup(failing, failing);
    const statuses = () => [hotQueryOptions(api, params).queryKey, boardActivityQueryOptions(api).queryKey].map((key) => queryClient.getQueryState(key)?.status);
    await load({ queryClient, api, preload: false });
    expect(statuses()).toEqual(['error', 'error']);

    const again = load({ queryClient, api, preload: false });

    expect(statuses()).toEqual(['pending', 'pending']);
    await again;
    expect(statuses()).toEqual(['error', 'error']);
  });
});

describe('/shared', () => {
  const at = (response: () => Response) => {
    const fetch = vi.fn<ApiFetch>(async () => response());
    return { api: createApiClient(fetch), queryClient: new QueryClient(), fetch };
  };

  it('warms the published threads with one read before the page renders', async () => {
    const { api, queryClient, fetch } = at(() => json({ shares: [], truncated: false }));

    await loadShared({ queryClient, api, preload: false });

    expect(queryClient.getQueryData(sharesQueryOptions(api).queryKey)).toEqual({ kind: 'listed', shares: [], truncated: false });
    expect(fetch.mock.calls.map(([input]) => urlText(input))).toEqual(['/api/shares']);
  });

  it('leaves a failed read to the QueryBoundary of the list', async () => {
    const { api, queryClient } = at(failing);

    await expect(loadShared({ queryClient, api, preload: false })).resolves.toBeUndefined();

    expect(queryClient.getQueryData(sharesQueryOptions(api).queryKey)).toBeUndefined();
  });
});

describe('a failed block of a preload', () => {
  const answering = (...answers: (() => Response)[]) => {
    const fetch = vi.fn<ApiFetch>(async () => (answers.shift() ?? failing)());
    const queryClient = new QueryClient();
    const api = createApiClient(fetch);
    return { api, queryClient, stateOf: () => queryClient.getQueryState(sharesQueryOptions(api).queryKey) };
  };

  it('is forgotten, so that the page reads it on arrival', async () => {
    const { api, queryClient, stateOf } = answering(failing);

    await loadShared({ queryClient, api, preload: true });

    expect(stateOf()).toBeUndefined();
  });

  it('is kept when the reader is already on the page, for its retry button', async () => {
    const { api, queryClient, stateOf } = answering(failing);

    await loadShared({ queryClient, api, preload: false });

    expect(stateOf()?.status).toBe('error');
  });

  it.each<[string, () => Response, () => Response, boolean, boolean]>([
    ['the ranking failed', failing, boards, false, true],
    ['the board list failed', ok, failing, true, false],
  ])('is forgotten alone, beside the other block of /hot, when %s', async (_name, hot, activity, hotKept, activityKept) => {
    const { api, queryClient } = setup(hot, activity);

    await loadHot({ queryClient, api, preload: true }, { window: '24h', sort: 'momentum' });

    expect(queryClient.getQueryState(hotQueryOptions(api, { window: '24h', sort: 'momentum' }).queryKey) !== undefined).toBe(hotKept);
    expect(queryClient.getQueryState(boardActivityQueryOptions(api).queryKey) !== undefined).toBe(activityKept);
  });

  it('keeps what an earlier read answered', async () => {
    const { api, queryClient, stateOf } = answering(() => json({ shares: [], truncated: false }), failing);
    await loadShared({ queryClient, api, preload: true });
    await queryClient.invalidateQueries({ queryKey: sharesQueryOptions(api).queryKey });

    await loadShared({ queryClient, api, preload: true });

    expect(stateOf()).toMatchObject({ status: 'error', data: { kind: 'listed', shares: [], truncated: false } });
  });
});
