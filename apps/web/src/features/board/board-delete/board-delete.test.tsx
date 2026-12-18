// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Outlet, RouterProvider, createMemoryHistory, createRootRoute, createRoute, createRouter } from '@tanstack/react-router';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SLUG } from '../../../server/domain.fixture';
import { ApiClientProvider } from '../../api/api-context';
import { type ApiFetch, createApiClient } from '../../api/client';
import { BoardDeleteAction } from './index';

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const urlText = (input: RequestInfo | URL): string => (input instanceof Request ? input.url : String(input));

/** Answers GET /api/viewer with `admin`, and DELETE /api/boards/news with `deleted`. */
const fakeAPI = (admin: boolean, deleted: () => Response) =>
  vi.fn<ApiFetch>(async (input, init) => {
    if (urlText(input).endsWith('/api/viewer')) return json({ admin });
    if (init?.method === 'DELETE') return deleted();
    return json({ error: 'NOT_FOUND' }, 404);
  });

const setup = (fetch: ApiFetch) => {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const rootRoute = createRootRoute({ component: Outlet });
  const routeTree = rootRoute.addChildren([
    createRoute({ getParentRoute: () => rootRoute, path: '/', component: () => <p>板一覧のページ</p> }),
    createRoute({ getParentRoute: () => rootRoute, path: '/news', component: () => <BoardDeleteAction board={SLUG} title="ニュース" /> }),
  ]);
  const router = createRouter({ routeTree, history: createMemoryHistory({ initialEntries: ['/news'] }) });
  render(
    <QueryClientProvider client={queryClient}>
      <ApiClientProvider client={createApiClient(fetch)}>
        <RouterProvider router={router} />
      </ApiClientProvider>
    </QueryClientProvider>,
  );
  return { queryClient, router };
};

const fillAndSubmit = async () => {
  fireEvent.click(await screen.findByRole('button', { name: '板を削除' }));
  fireEvent.change(await screen.findByRole('textbox', { name: '削除の理由' }), { target: { value: 'spam' } });
  fireEvent.change(screen.getByRole('textbox', { name: /確認のため/ }), { target: { value: 'news' } });
  fireEvent.click(screen.getByRole('button', { name: '削除する' }));
};

beforeEach(() => {
  // jsdom has no CSS.escape; react-aria's overlays use it.
  globalThis.CSS = { escape: (value: string) => value } as typeof CSS;
});

afterEach(() => {
  cleanup();
});

describe('BoardDeleteAction', () => {
  it('shows nothing to a viewer who is not an admin', async () => {
    const fetch = fakeAPI(false, () => json({}));
    setup(fetch);

    await waitFor(() => expect(fetch).toHaveBeenCalled());
    await act(async () => Promise.resolve());

    expect(screen.queryByRole('button', { name: '板を削除' })).toBeNull();
  });

  it('deletes the board for an admin, forgets the board list and goes to /', async () => {
    const fetch = fakeAPI(true, () => json({ deleted: { board: 'news' } }));
    const { queryClient, router } = setup(fetch);
    queryClient.setQueryData(['boards'], { items: [], nextCursor: null });

    await fillAndSubmit();

    await screen.findByText('板一覧のページ');
    expect(router.state.location.pathname).toBe('/');
    const sent = fetch.mock.calls.find(([, init]) => init?.method === 'DELETE');
    expect(sent === undefined ? undefined : urlText(sent[0])).toBe('/api/boards/news');
    expect(fetch.mock.calls.filter(([, init]) => init?.method === 'DELETE')).toHaveLength(1);
    expect(queryClient.getQueryState(['boards'])?.isInvalidated).toBe(true);
  });

  it('keeps the dialog open with an alert when the delete fails', async () => {
    const fetch = fakeAPI(true, () => json({ error: 'FORBIDDEN' }, 403));
    setup(fetch);

    await fillAndSubmit();

    expect((await screen.findByRole('alert')).textContent).toBe('削除できるのは管理者だけです。');
    expect(screen.getByRole('dialog')).toBeTruthy();
  });
});
