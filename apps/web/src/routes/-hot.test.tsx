// @vitest-environment jsdom
import { QueryClientProvider } from '@tanstack/react-query';
import { RouterProvider, createMemoryHistory, createRouter } from '@tanstack/react-router';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type ApiFetch, createApiClient } from '../features/api/client';
import { createQueryClient } from '../features/api/query-client';
import { routeTree } from '../routeTree.gen';

const urlText = (input: RequestInfo | URL): string => (input instanceof Request ? input.url : String(input));

const answer = (url: string) => (url.startsWith('/api/hot') ? { window: '24h', sort: 'latest', threads: [], nextCursor: null } : { boards: [] });

const open = async (path: string) => {
  const fetch = vi.fn<ApiFetch>(async (input) => new Response(JSON.stringify(answer(urlText(input))), { headers: { 'content-type': 'application/json' } }));
  const queryClient = createQueryClient();
  const router = createRouter({ routeTree, context: { queryClient, api: createApiClient(fetch) }, history: createMemoryHistory({ initialEntries: [path] }) });
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  const box = await screen.findByRole<HTMLInputElement>('searchbox', { name: 'Thread title' });
  // The board filter is drawn once its list has come: by then the page has asked for everything it will.
  await screen.findByRole('button', { name: /Board/ });
  const asked = (start: string) => fetch.mock.calls.map(([input]) => urlText(input)).filter((url) => url.startsWith(start));
  return { box, asked };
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

describe('/hot', () => {
  it('looks for a title of digits', async () => {
    const { box, asked } = await open('/hot?q=2026');
    expect(box.value).toBe('2026');
    expect(asked('/api/hot')).toEqual([expect.stringContaining('query=2026')]);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('keeps a keyword over the limit in the box, asks for no ranking, and says why', async () => {
    const keyword = 'a'.repeat(201);
    const { box, asked } = await open(`/hot?q=${keyword}`);
    expect((await screen.findByRole('alert')).textContent).toBe('Not searched: keywords can be up to 200 characters long.');
    expect(box.value).toBe(keyword);
    expect(asked('/api/hot')).toEqual([]);
    expect(asked('/api/activity/boards')).toHaveLength(1);
  });
});
