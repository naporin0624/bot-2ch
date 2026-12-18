import { createFileRoute, useNavigate } from '@tanstack/react-router';
import { useCallback } from 'react';
import { z } from 'zod';
import { PageMain } from '../components/page-main';
import { boardActivityQueryOptions, hotQueryOptions } from '../features/api/social';
import { HOME_HOT, HomeLayout, type HomeTab } from '../features/home/home-layout';
import * as styles from '../features/home/home-layout/page.css';

const tabSchema = z.enum(['hot', 'boards']);

/** Mobile tab; an unknown or missing one means 話題. */
type HomeSearch = { readonly tab?: HomeTab };

const validateSearch = (raw: Record<string, unknown>): HomeSearch => ({ tab: tabSchema.safeParse(raw['tab']).data });

const HomePage = () => {
  const tab = Route.useSearch({ select: (search) => search.tab ?? 'hot' });
  const navigate = useNavigate({ from: '/' });
  const handleTab = useCallback(async (next: HomeTab) => navigate({ search: { tab: next === 'hot' ? undefined : next }, replace: true }), [navigate]);
  return (
    <PageMain>
      <h1 className={styles.title}>bot-2ch</h1>
      <HomeLayout tab={tab} onTabChange={handleTab} />
    </PageMain>
  );
};

export const Route = createFileRoute('/')({
  validateSearch,
  loader: async ({ context }) => {
    await context.queryClient.query(boardActivityQueryOptions(context.api));
    await context.queryClient.query(hotQueryOptions(context.api, HOME_HOT));
  },
  head: () => ({ meta: [{ title: 'bot-2ch' }] }),
  component: HomePage,
});
