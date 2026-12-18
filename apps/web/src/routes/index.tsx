import { createFileRoute, useNavigate } from '@tanstack/react-router';
import { useCallback } from 'react';
import { PageMain } from '../components/page-main';
import { loadHome } from '../features/api/page-blocks';
import { HomeLayout } from '../features/home/home-layout';
import * as styles from '../features/home/home-layout/page.css';
import type { HotSort } from '@bot-2ch/domain/hot';
import { homeHotSortOf, homeTabOf, type HomeTab, tabSearch, validateHomeSearch } from '../features/home/home-tab';
import { sortSearch } from '../features/hot/hot-search';

const HomePage = () => {
  const tab = Route.useSearch({ select: homeTabOf });
  const sort = Route.useSearch({ select: homeHotSortOf });
  const navigate = useNavigate({ from: '/' });
  const handleTab = useCallback(async (next: HomeTab) => navigate({ search: (prev) => ({ ...prev, ...tabSearch(next) }), replace: true }), [navigate]);
  const handleSort = useCallback(async (next: HotSort) => navigate({ search: (prev) => ({ ...prev, sort: sortSearch(next) }), replace: true }), [navigate]);
  return (
    <PageMain>
      <h1 className={styles.title}>bot-2ch</h1>
      <HomeLayout tab={tab} onTabChange={handleTab} sort={sort} onSortChange={handleSort} />
    </PageMain>
  );
};

export const Route = createFileRoute('/')({
  validateSearch: validateHomeSearch,
  loaderDeps: ({ search }) => ({ sort: homeHotSortOf(search) }),
  loader: async ({ context, deps }) => loadHome(context, deps.sort),
  head: () => ({ meta: [{ title: 'bot-2ch' }] }),
  component: HomePage,
});
