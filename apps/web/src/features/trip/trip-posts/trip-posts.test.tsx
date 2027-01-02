// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouterProvider, createMemoryHistory, createRootRoute, createRouter } from '@tanstack/react-router';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { type ComponentType, Suspense } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiClientProvider } from '../../api/api-context';
import { type ApiFetch, createApiClient } from '../../api/client';
import { TripMentions, TripPosts } from './index';

const TRIP = 'abcdefghij';

const json = (body: unknown, status = 200, headers: Readonly<Record<string, string>> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });

const FIRST = { posts: [], mentions: [], nextCursor: 'next' };
const LAST = { posts: [], mentions: [], nextCursor: null };

const setup = (List: ComponentType<{ readonly trip: string }>, ...later: readonly Response[]) => {
  const fetch = vi.fn<ApiFetch>().mockResolvedValueOnce(json(FIRST));
  for (const answer of later) fetch.mockResolvedValueOnce(answer);
  const page = () => (
    <Suspense>
      <List trip={TRIP} />
    </Suspense>
  );
  const router = createRouter({ routeTree: createRootRoute({ component: page }), history: createMemoryHistory() });
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <ApiClientProvider client={createApiClient(fetch)}>
        <RouterProvider router={router} />
      </ApiClientProvider>
    </QueryClientProvider>,
  );
  return fetch;
};

const pressMore = async () => fireEvent.click(await screen.findByRole('button', { name: 'More' }));

afterEach(cleanup);

describe.each([
  ['TripPosts', TripPosts],
  ['TripMentions', TripMentions],
])('%s: More', (_name, List) => {
  it('says nothing before a read fails', async () => {
    setup(List);
    await screen.findByRole('button', { name: 'More' });
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('says how long to wait when the read was refused', async () => {
    setup(List, json({ error: 'RATE_LIMITED' }, 429, { 'retry-after': '30' }));
    await pressMore();
    expect((await screen.findByRole('alert')).textContent).toBe('続きを読み込めませんでした。読み込みが多すぎます。30 秒ほど待ってから、もう一度読み込んでください。');
    expect(screen.getByRole('button', { name: 'More' })).toBeTruthy();
  });

  it('says that the read failed, until the next one comes through', async () => {
    const fetch = setup(List, json({ error: 'STORAGE_UNAVAILABLE' }, 503), json(LAST));
    await pressMore();
    expect((await screen.findByRole('alert')).textContent).toBe('続きを読み込めませんでした。');

    await pressMore();
    await waitFor(() => expect(screen.queryByRole('button', { name: 'More' })).toBeNull());
    expect(screen.queryByRole('alert')).toBeNull();
    expect(fetch).toHaveBeenCalledTimes(3);
  });
});
