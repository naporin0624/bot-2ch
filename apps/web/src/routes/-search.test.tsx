// @vitest-environment jsdom
import { QueryClientProvider } from '@tanstack/react-query';
import { RouterProvider, createMemoryHistory, createRouter } from '@tanstack/react-router';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type ApiFetch, createApiClient } from '../features/api/client';
import { createQueryClient } from '../features/api/query-client';
import { routeTree } from '../routeTree.gen';

const urlText = (input: RequestInfo | URL): string => (input instanceof Request ? input.url : String(input));

const open = async (path: string) => {
  const fetch = vi.fn<ApiFetch>(async () => new Response(JSON.stringify({ hits: [], nextCursor: null }), { headers: { 'content-type': 'application/json' } }));
  const queryClient = createQueryClient();
  const router = createRouter({ routeTree, context: { queryClient, api: createApiClient(fetch) }, history: createMemoryHistory({ initialEntries: [path] }) });
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  const box = await screen.findByRole<HTMLInputElement>('searchbox', { name: 'Keywords' });
  const searches = () => fetch.mock.calls.map(([input]) => urlText(input)).filter((url) => url.startsWith('/api/search'));
  return { box, searches };
};

beforeEach(() => {
  Object.defineProperty(window, 'matchMedia', { configurable: true, value: () => ({ matches: false }) as MediaQueryList });
  vi.spyOn(window, 'scrollTo').mockImplementation(() => undefined);
  // The root route draws <html> itself, which testing-library puts in a <div>.
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('/search', () => {
  it('searches for a query of digits', async () => {
    const { box, searches } = await open('/search?q=2026');
    await screen.findByText('No results.');
    expect(box.value).toBe('2026');
    expect(searches()).toEqual([expect.stringContaining('q=2026')]);
  });

  it('keeps a query over the limit in the box, does not search, and says why', async () => {
    const query = 'a'.repeat(201);
    const { box, searches } = await open(`/search?q=${query}`);
    expect((await screen.findByRole('alert')).textContent).toBe('Not searched: keywords can be up to 200 characters long.');
    expect(box.value).toBe(query);
    expect(searches()).toEqual([]);
  });

  it('says nothing without a query', async () => {
    const { searches } = await open('/search');
    expect(screen.queryByRole('alert')).toBeNull();
    expect(searches()).toEqual([]);
  });
});
