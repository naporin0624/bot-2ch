// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SLUG, THREAD_ID } from '../../../server/domain.fixture';
import { ApiClientProvider } from '../../api/api-context';
import { createApiClient } from '../../api/client';
import { boardActivityQueryOptions, hotQueryOptions } from '../../api/social';
import { homeHot, HomeLayout } from './index';

vi.mock('@tanstack/react-router', () => ({
  Link: ({ children, className, to }: { readonly children: ReactNode; readonly className?: string; readonly to: string }) => (
    <a className={className} href={to}>
      {children}
    </a>
  ),
}));

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const api = createApiClient(async () => {
  throw new Error('no fetch in this test');
});

const FETCHED_AT = Date.UTC(2026, 11, 19, 3, 0, 0);

const seeded = (sort: 'momentum' | 'latest') => {
  const queryClient = new QueryClient();
  queryClient.setQueryData(boardActivityQueryOptions(api).queryKey, [{ board: { slug: SLUG, title: 'ニュース', description: '', createdAt: 0, lastPostedAt: 0 }, threadCount: 3 }]);
  queryClient.setQueryData(
    hotQueryOptions(api, homeHot(sort)).queryKey,
    {
      window: '24h',
      sort,
      threads: [{ id: THREAD_ID, board: SLUG, title: '盛り上がりスレ', postCount: 9, lastPostedAt: FETCHED_AT - 5 * 60_000, count: 6, ratePerDay: 6 }],
      nextCursor: null,
    },
    { updatedAt: FETCHED_AT },
  );
  return queryClient;
};

const renderHome = (
  tab: 'hot' | 'boards',
  onTabChange = vi.fn<(tab: 'hot' | 'boards') => void>(),
  sort: 'momentum' | 'latest' = 'momentum',
  onSortChange = vi.fn<(sort: 'momentum' | 'latest') => void>(),
) => {
  render(
    <QueryClientProvider client={seeded(sort)}>
      <ApiClientProvider client={api}>
        <HomeLayout tab={tab} onTabChange={onTabChange} sort={sort} onSortChange={onSortChange} />
      </ApiClientProvider>
    </QueryClientProvider>,
  );
  return { onTabChange, onSortChange };
};

describe('HomeLayout', () => {
  it('lays out both blocks for wide screens: boards with their thread counts, and 話題 with a way to /hot', () => {
    renderHome('hot');

    const [wideBoards, wideHot] = screen.getAllByRole('region').slice(0, 2);
    expect(within(wideBoards ?? document.body).getByRole('heading', { name: 'Boards' })).toBeTruthy();
    expect(
      within(wideBoards ?? document.body)
        .getByRole('link', { name: 'ニュース' })
        .getAttribute('href'),
    ).toBe('/$board');
    expect(within(wideBoards ?? document.body).getByText('3 threads')).toBeTruthy();
    expect(within(wideHot ?? document.body).getByRole('heading', { name: 'Hot (24h)' })).toBeTruthy();
    expect(within(wideHot ?? document.body).getByRole('link', { name: '盛り上がりスレ' })).toBeTruthy();
    expect(within(wideHot ?? document.body).getByText('6.0 posts/day')).toBeTruthy();
    expect(within(wideHot ?? document.body).getByRole('list', { name: 'Most active threads, past 24 hours' })).toBeTruthy();
    expect(
      within(wideHot ?? document.body)
        .getByRole('link', { name: 'More hot threads →' })
        .getAttribute('href'),
    ).toBe('/hot');
  });

  it('offers Hot | Latest in the hot block header, Hot selected by default, and reports a change', () => {
    const { onSortChange } = renderHome('hot');

    const [wideOrder] = screen.getAllByRole('radiogroup', { name: 'Sort threads by' });
    expect(
      within(wideOrder ?? document.body)
        .getByRole('radio', { name: 'Hot' })
        .getAttribute('aria-checked'),
    ).toBe('true');
    expect(
      within(wideOrder ?? document.body)
        .getByRole('radio', { name: 'Latest' })
        .getAttribute('aria-checked'),
    ).toBe('false');
    fireEvent.click(within(wideOrder ?? document.body).getByRole('radio', { name: 'Latest' }));

    expect(onSortChange).toHaveBeenCalledWith('latest');
  });

  it('in Latest, shows when each thread was last posted to instead of its rate', () => {
    renderHome('hot', undefined, 'latest');

    const [wideHot] = screen.getAllByRole('region').slice(1, 2);
    const list = within(wideHot ?? document.body).getByRole('list', { name: 'Threads by latest post, past 24 hours' });
    expect(within(list).getByText('5 min ago').closest('time')?.getAttribute('dateTime')).toBe(new Date(FETCHED_AT - 5 * 60_000).toISOString());
    expect(within(list).queryByText(/posts\/day/)).toBeNull();
    expect(
      within(wideHot ?? document.body)
        .getByRole('radio', { name: 'Latest' })
        .getAttribute('aria-checked'),
    ).toBe('true');
  });

  it('leaves the error of one order behind when the other order is picked', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const queryClient = seeded('momentum');
    queryClient.setDefaultOptions({ queries: { retry: false } });
    const tree = (sort: 'momentum' | 'latest') => (
      <QueryClientProvider client={queryClient}>
        <ApiClientProvider client={api}>
          <HomeLayout tab="hot" onTabChange={vi.fn<(tab: 'hot' | 'boards') => void>()} sort={sort} onSortChange={vi.fn<(sort: 'momentum' | 'latest') => void>()} />
        </ApiClientProvider>
      </QueryClientProvider>
    );
    const { rerender } = render(tree('latest'));
    expect((await screen.findAllByRole('button', { name: 'Retry' })).length).toBeGreaterThan(0);

    rerender(tree('momentum'));

    await waitFor(() => expect(screen.queryAllByRole('button', { name: 'Retry' })).toEqual([]));
    expect(screen.getAllByRole('link', { name: '盛り上がりスレ' }).length).toBeGreaterThan(0);
  });

  it('selects 話題 in the narrow tabs by default and shows only its panel', () => {
    renderHome('hot');

    expect(screen.getByRole('tab', { name: 'Hot' }).getAttribute('aria-selected')).toBe('true');
    expect(screen.getByRole('tab', { name: 'Boards' }).getAttribute('aria-selected')).toBe('false');
    expect(within(screen.getByRole('tabpanel')).getByRole('heading', { name: 'Hot (24h)' })).toBeTruthy();
  });

  it('shows the 板 panel when the URL asks for it, and reports a tab change', () => {
    const { onTabChange } = renderHome('boards');

    expect(within(screen.getByRole('tabpanel')).getByRole('heading', { name: 'Boards' })).toBeTruthy();
    fireEvent.click(screen.getByRole('tab', { name: 'Hot' }));

    expect(onTabChange).toHaveBeenCalledWith('hot');
  });

  it('marks the English chrome lang="en" and leaves the board and thread titles in the page language', () => {
    renderHome('hot');

    const english = (element: Element) => element.closest('[lang="en"]') !== null;
    expect([
      english(screen.getAllByRole('heading', { name: 'Boards' })[0] ?? document.body),
      english(screen.getByRole('tablist')),
      english(screen.getByRole('tab', { name: 'Hot' })),
      english(screen.getByText('3 threads')),
      english(screen.getAllByRole('link', { name: 'ニュース' })[0] ?? document.body),
      english(screen.getAllByRole('link', { name: '盛り上がりスレ' })[0] ?? document.body),
    ]).toEqual([true, true, true, true, false, false]);
  });
});
