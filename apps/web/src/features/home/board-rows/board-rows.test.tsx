// @vitest-environment jsdom
import { dehydrate, hydrate, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { hydrateRoot } from 'react-dom/client';
import { renderToString } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { BoardActivity } from '../../../server/repositories/ports';
import { SLUG } from '../../../server/domain.fixture';
import { ApiClientProvider } from '../../api/api-context';
import { createApiClient } from '../../api/client';
import { boardActivityQueryOptions } from '../../api/social';
import { BoardRows } from './index';

vi.mock('@tanstack/react-router', () => ({
  Link: ({ children, className, to }: { readonly children: ReactNode; readonly className?: string; readonly to: string }) => (
    <a className={className} href={to}>
      {children}
    </a>
  ),
}));

afterEach(cleanup);

const api = createApiClient(async () => {
  throw new Error('no fetch in this test');
});

// 2026-12-18T19:01:00Z is 2026/12/19 04:01 in Tokyo.
const FETCHED_AT = Date.UTC(2026, 11, 18, 19, 1, 0);
const MINUTE = 60_000;

const activity = (lastPostedAt: number, threadCount = 3): BoardActivity => ({
  board: { slug: SLUG, title: 'ニュース', description: '', createdAt: 0, lastPostedAt },
  threadCount,
});

const seeded = (activities: readonly BoardActivity[]) => {
  const queryClient = new QueryClient({ defaultOptions: { queries: { staleTime: Number.POSITIVE_INFINITY, refetchInterval: false } } });
  queryClient.setQueryData(boardActivityQueryOptions(api).queryKey, [...activities], { updatedAt: FETCHED_AT });
  return queryClient;
};

const tree = (queryClient: QueryClient) => (
  <QueryClientProvider client={queryClient}>
    <ApiClientProvider client={api}>
      <BoardRows label="Boards" />
    </ApiClientProvider>
  </QueryClientProvider>
);

describe('BoardRows', () => {
  it.each<{ name: string; lastPostedAt: number; text: string }>([
    { name: 'under a minute before the fetch', lastPostedAt: FETCHED_AT - 30_000, text: 'just now' },
    { name: 'minutes before the fetch', lastPostedAt: FETCHED_AT - 5 * MINUTE, text: '5 min ago' },
    { name: 'an hour or more before the fetch', lastPostedAt: FETCHED_AT - 60 * MINUTE, text: '12/19 03:01' },
  ])('shows the latest post $name as "$text", the exact instant in datetime and title', ({ lastPostedAt, text }) => {
    render(tree(seeded([activity(lastPostedAt)])));

    const time = screen.getByText(text).closest('time');
    expect([time?.tagName, time?.getAttribute('datetime'), time?.getAttribute('title')]).toEqual([
      'TIME',
      new Date(lastPostedAt).toISOString(),
      expect.stringMatching(/^2026\/12\/19\(土\) 0[34]:\d\d:\d\d$/),
    ]);
  });

  it.each<{ count: number; label: string }>([
    { count: 1, label: '1 thread' },
    { count: 3, label: '3 threads' },
  ])('reads a count of $count as "$label" in text a screen reader reaches, not in an aria-label of a span', ({ count, label }) => {
    const { container } = render(tree(seeded([activity(FETCHED_AT, count)])));

    expect([screen.getByText(label).closest('[aria-hidden="true"]'), screen.getByText(`(${count})`).getAttribute('aria-hidden'), container.querySelector('[aria-label]:not(ol)')]).toEqual([
      null,
      'true',
      null,
    ]);
  });

  it('keeps the Japanese weekday of the title out of lang="en": only the relative text is English', () => {
    render(tree(seeded([activity(FETCHED_AT - 5 * MINUTE)])));

    const time = screen.getByText('5 min ago').closest('time');
    expect([time?.getAttribute('lang'), time?.closest('[lang="en"]'), screen.getByText('5 min ago').getAttribute('lang')]).toEqual([null, null, 'en']);
  });

  it('says how boards are made when there are none', () => {
    render(tree(seeded([])));

    expect(screen.getByText('No boards yet. Bots create them with the MCP tool create_board.')).toBeTruthy();
  });

  it('hydrates the relative time without a mismatch: the server and the browser count from the same fetch', async () => {
    const server = seeded([activity(FETCHED_AT - 5 * MINUTE)]);
    const html = renderToString(tree(server));
    const browser = new QueryClient({ defaultOptions: { queries: { staleTime: Number.POSITIVE_INFINITY, refetchInterval: false } } });
    hydrate(browser, dehydrate(server));
    const container = document.createElement('div');
    container.innerHTML = html;
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const recoverable = vi.fn<(error: unknown) => void>();

    await act(async () => {
      hydrateRoot(container, tree(browser), { onRecoverableError: recoverable });
    });

    expect([html.includes('5 min ago'), container.querySelector('time')?.textContent, errors.mock.calls, recoverable.mock.calls]).toEqual([true, '5 min ago', [], []]);
    errors.mockRestore();
  });
});
