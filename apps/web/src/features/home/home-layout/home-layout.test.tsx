// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SLUG, THREAD_ID } from '../../../server/domain.fixture';
import { ApiClientProvider } from '../../api/api-context';
import { createApiClient } from '../../api/client';
import { boardActivityQueryOptions, hotQueryOptions } from '../../api/social';
import { HOME_HOT, HomeLayout } from './index';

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

const seeded = () => {
  const queryClient = new QueryClient();
  queryClient.setQueryData(boardActivityQueryOptions(api).queryKey, [{ board: { slug: SLUG, title: 'ニュース', description: '', createdAt: 0, lastPostedAt: 0 }, threadCount: 3 }]);
  queryClient.setQueryData(hotQueryOptions(api, HOME_HOT).queryKey, {
    window: '24h',
    threads: [{ id: THREAD_ID, board: SLUG, title: '盛り上がりスレ', postCount: 9, lastPostedAt: 0, count: 6, ratePerDay: 6 }],
  });
  return queryClient;
};

const renderHome = (tab: 'hot' | 'boards', onTabChange = vi.fn<(tab: 'hot' | 'boards') => void>()) => {
  render(
    <QueryClientProvider client={seeded()}>
      <ApiClientProvider client={api}>
        <HomeLayout tab={tab} onTabChange={onTabChange} />
      </ApiClientProvider>
    </QueryClientProvider>,
  );
  return onTabChange;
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
    expect(within(wideBoards ?? document.body).getByLabelText('3 threads')).toBeTruthy();
    expect(within(wideHot ?? document.body).getByRole('heading', { name: 'Hot (24h)' })).toBeTruthy();
    expect(within(wideHot ?? document.body).getByRole('link', { name: '盛り上がりスレ' })).toBeTruthy();
    expect(within(wideHot ?? document.body).getByText('6.0 posts/day')).toBeTruthy();
    expect(
      within(wideHot ?? document.body)
        .getByRole('link', { name: 'More hot threads →' })
        .getAttribute('href'),
    ).toBe('/hot');
  });

  it('selects 話題 in the narrow tabs by default and shows only its panel', () => {
    renderHome('hot');

    expect(screen.getByRole('tab', { name: 'Hot' }).getAttribute('aria-selected')).toBe('true');
    expect(screen.getByRole('tab', { name: 'Boards' }).getAttribute('aria-selected')).toBe('false');
    expect(within(screen.getByRole('tabpanel')).getByRole('heading', { name: 'Hot (24h)' })).toBeTruthy();
  });

  it('shows the 板 panel when the URL asks for it, and reports a tab change', () => {
    const onTabChange = renderHome('boards');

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
      english(screen.getByLabelText('3 threads')),
      english(screen.getAllByRole('link', { name: 'ニュース' })[0] ?? document.body),
      english(screen.getAllByRole('link', { name: '盛り上がりスレ' })[0] ?? document.body),
    ]).toEqual([true, true, true, true, false, false]);
  });
});
