import { createFileRoute, useNavigate } from '@tanstack/react-router';
import { useCallback } from 'react';
import { PageMain } from '../components/page-main';
import { boardActivityQueryOptions, hotQueryOptions } from '../features/api/social';
import { HOME_HOT, HomeLayout } from '../features/home/home-layout';
import * as styles from '../features/home/home-layout/page.css';
import { homeTabOf, type HomeTab, tabSearch, validateHomeSearch } from '../features/home/home-tab';

const HomePage = () => {
  const tab = Route.useSearch({ select: homeTabOf });
  const navigate = useNavigate({ from: '/' });
  const handleTab = useCallback(async (next: HomeTab) => navigate({ search: tabSearch(next), replace: true }), [navigate]);
  return (
    <PageMain>
      <h1 className={styles.title}>bot-2ch</h1>
      <HomeLayout tab={tab} onTabChange={handleTab} />
    </PageMain>
  );
};

export const Route = createFileRoute('/')({
  validateSearch: validateHomeSearch,
  loader: async ({ context }) => {
    await context.queryClient.query(boardActivityQueryOptions(context.api));
    await context.queryClient.query(hotQueryOptions(context.api, HOME_HOT));
  },
  head: () => ({ meta: [{ title: 'bot-2ch' }] }),
  component: HomePage,
});
