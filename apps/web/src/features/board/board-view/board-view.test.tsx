// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Outlet, RouterProvider, createMemoryHistory, createRootRoute, createRoute, createRouter } from '@tanstack/react-router';
import { act, cleanup, render, screen } from '@testing-library/react';
import { Suspense } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SLUG, board } from '../../../server/domain.fixture';
import { ApiClientProvider } from '../../api/api-context';
import { type ApiFetch, createApiClient } from '../../api/client';
import { boardQueryKey } from '../../api/queries';
import { BoardHeader } from './index';

const urlText = (input: RequestInfo | URL): string => (input instanceof Request ? input.url : input instanceof URL ? input.href : input);

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const setup = (fetch: ApiFetch) => {
  // A 503 is retried (retryUnlessNotFound); no delay keeps the test fast.
  const queryClient = new QueryClient({ defaultOptions: { queries: { retryDelay: 0 } } });
  queryClient.setQueryData(boardQueryKey(SLUG), board);
  const rootRoute = createRootRoute({ component: Outlet });
  const header = () => (
    <Suspense fallback={null}>
      <BoardHeader board={SLUG} sort="bump" />
    </Suspense>
  );
  const routeTree = rootRoute.addChildren([createRoute({ getParentRoute: () => rootRoute, path: '/news', component: header })]);
  const router = createRouter({ routeTree, history: createMemoryHistory({ initialEntries: ['/news'] }) });
  render(
    <QueryClientProvider client={queryClient}>
      <ApiClientProvider client={createApiClient(fetch)}>
        <RouterProvider router={router} />
      </ApiClientProvider>
    </QueryClientProvider>,
  );
  return queryClient;
};

afterEach(() => {
  cleanup();
});

describe('BoardHeader', () => {
  it('says the board was deleted once its refetch answers 404, keeping the title', async () => {
    const fetch = vi.fn<ApiFetch>(async (input) => (urlText(input).endsWith('/api/boards/news') ? json({ error: 'BOARD_NOT_FOUND' }, 404) : json({ admin: true })));
    const queryClient = setup(fetch);
    await screen.findByRole('heading', { name: 'ニュース' });

    await act(async () => queryClient.invalidateQueries({ queryKey: boardQueryKey(SLUG), exact: true }));

    expect((await screen.findByRole('status')).textContent).toContain('This board was deleted.');
    expect(screen.getByRole('heading', { name: 'ニュース' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Delete board' })).toBeNull();
  });

  it('keeps showing the board through a refetch that fails for another reason', async () => {
    const fetch = vi.fn<ApiFetch>(async (input) => (urlText(input).endsWith('/api/boards/news') ? json({ error: 'STORAGE_UNAVAILABLE' }, 503) : json({ admin: false })));
    const queryClient = setup(fetch);
    await screen.findByRole('heading', { name: 'ニュース' });

    await act(async () => queryClient.refetchQueries({ queryKey: boardQueryKey(SLUG), exact: true }));

    expect(fetch.mock.calls.filter(([input]) => urlText(input).endsWith('/api/boards/news'))).toHaveLength(4);
    expect(screen.queryByRole('status')).toBeNull();
  });
});
