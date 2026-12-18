// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Outlet, RouterProvider, createMemoryHistory, createRootRoute, createRoute, createRouter } from '@tanstack/react-router';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { StrictMode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BoardSlug } from '@bot-2ch/domain/model';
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

const BoardPage = () => {
  const { board } = boardRoute.useParams();
  return <BoardDeleteAction board={board as BoardSlug} title={board} />;
};

const rootRoute = createRootRoute({ component: Outlet });
const boardRoute = createRoute({ getParentRoute: () => rootRoute, path: '/$board', component: BoardPage });

const setup = (fetch: ApiFetch, { strict = false }: { readonly strict?: boolean } = {}) => {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const routeTree = rootRoute.addChildren([
    createRoute({ getParentRoute: () => rootRoute, path: '/', component: () => <p>板一覧のページ</p> }),
    createRoute({ getParentRoute: () => rootRoute, path: '/elsewhere/page', component: () => <p>別のページ</p> }),
    boardRoute,
  ]);
  const router = createRouter({ routeTree, history: createMemoryHistory({ initialEntries: ['/news'] }) });
  const app = (
    <QueryClientProvider client={queryClient}>
      <ApiClientProvider client={createApiClient(fetch)}>
        <RouterProvider router={router} />
      </ApiClientProvider>
    </QueryClientProvider>
  );
  render(strict ? <StrictMode>{app}</StrictMode> : app);
  return { queryClient, router };
};

const fill = async (slug = 'news') => {
  fireEvent.click(await screen.findByRole('button', { name: '板を削除' }));
  fireEvent.change(await screen.findByRole('textbox', { name: '削除の理由' }), { target: { value: 'spam' } });
  fireEvent.change(screen.getByRole('textbox', { name: /確認のため/ }), { target: { value: slug } });
};

const fillAndSubmit = async () => {
  await fill();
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
    queryClient.setQueryData(['activity', 'boards'], []);
    queryClient.setQueryData(['hot', '24h', null, null, 8], { threads: [] });

    await fillAndSubmit();

    await screen.findByText('板一覧のページ');
    expect(router.state.location.pathname).toBe('/');
    const sent = fetch.mock.calls.find(([, init]) => init?.method === 'DELETE');
    expect(sent === undefined ? undefined : urlText(sent[0])).toBe('/api/boards/news');
    expect(fetch.mock.calls.filter(([, init]) => init?.method === 'DELETE')).toHaveLength(1);
    expect(queryClient.getQueryState(['boards'])?.isInvalidated).toBe(true);
    // `/` lists boards from the activity query and shows the hot threads: both drop the deleted board.
    expect(queryClient.getQueryState(['activity', 'boards'])?.isInvalidated).toBe(true);
    expect(queryClient.getQueryState(['hot', '24h', null, null, 8])?.isInvalidated).toBe(true);
  });

  it("keeps working through StrictMode's unmount / mount", async () => {
    const { router } = setup(
      fakeAPI(true, () => json({ deleted: { board: 'news' } })),
      { strict: true },
    );

    await fillAndSubmit();

    await screen.findByText('板一覧のページ');
    expect(router.state.location.pathname).toBe('/');
  });

  it('confirms with an alertdialog, the role for an irreversible confirmation', async () => {
    setup(fakeAPI(true, () => json({})));

    await fill();

    expect(screen.getByRole('alertdialog')).toBeTruthy();
  });

  it('asks for the slug of the board now shown after moving from one board to another', async () => {
    const { router } = setup(fakeAPI(true, () => json({})));
    await screen.findByRole('button', { name: '板を削除' });

    await act(async () => router.navigate({ to: '/$board', params: { board: 'tech' } }));
    await fill('tech');

    expect(screen.getByRole('button', { name: '削除する' }).hasAttribute('disabled')).toBe(false);
  });

  it('stays on the page the reader moved to when the answer comes after leaving the board', async () => {
    let answer: (response: Response) => void = () => undefined;
    const fetch = vi.fn<ApiFetch>(async (input, init) => {
      if (urlText(input).endsWith('/api/viewer')) return json({ admin: true });
      if (init?.method === 'DELETE') return new Promise<Response>((resolve) => (answer = resolve));
      return json({ error: 'NOT_FOUND' }, 404);
    });
    const { queryClient, router } = setup(fetch);
    queryClient.setQueryData(['activity', 'boards'], []);

    await fillAndSubmit();
    await act(async () => router.navigate({ to: '/elsewhere/page' }));
    await screen.findByText('別のページ');
    await act(async () => answer(json({ deleted: { board: 'news' } })));

    await waitFor(() => expect(queryClient.getQueryState(['activity', 'boards'])?.isInvalidated).toBe(true));
    expect(router.state.location.pathname).toBe('/elsewhere/page');
  });

  it('keeps the dialog open with an alert when the delete fails', async () => {
    const fetch = fakeAPI(true, () => json({ error: 'FORBIDDEN' }, 403));
    setup(fetch);

    await fillAndSubmit();

    expect((await screen.findByRole('alert')).textContent).toBe('削除できるのは管理者だけです。');
    expect(screen.getByRole('alertdialog')).toBeTruthy();
  });
});
