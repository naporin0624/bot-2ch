import { DEFAULT_HOT_WINDOW, hotWindowSchema } from '@bot-2ch/domain/hot';
import type { BoardSlug } from '@bot-2ch/domain/model';
import { MAX_QUERY_CHARS, boardSlugSchema } from '@bot-2ch/domain/schemas';
import { createFileRoute, useNavigate } from '@tanstack/react-router';
import { useCallback, useMemo } from 'react';
import { z } from 'zod';
import { PageMain, PageTitle } from '../components/page-main';
import { QueryBoundary } from '../components/query-boundary';
import { boardActivityQueryOptions, hotQueryOptions } from '../features/api/social';
import type { HotParams } from '../features/api/social';
import { HOT_WINDOW_LABELS } from '../features/hot/format-rate';
import { HotBoardFilter, HotBoardFilterSkeleton, HotQueryForm, type HotSearch, HotWindowSwitch } from '../features/hot/hot-filters';
import * as filterStyles from '../features/hot/hot-filters/styles.css';
import { HotList, HotListSkeleton } from '../features/hot/hot-list';
import { useBoardRefresh } from '../features/realtime-port';

/** Threads /hot lists. */
const HOT_PAGE_LIMIT = 50;

const querySchema = z.string().trim().min(1).max(MAX_QUERY_CHARS);

/** A missing or invalid value falls back: no keyword, the 24h window, every board. */
const validateSearch = (raw: Record<string, unknown>): Partial<HotSearch> => ({
  q: querySchema.safeParse(raw['q']).data,
  window: hotWindowSchema.safeParse(raw['window']).data,
  board: boardSlugSchema.safeParse(raw['board']).data,
});

const toParams = (search: HotSearch): HotParams => ({
  window: search.window,
  limit: HOT_PAGE_LIMIT,
  ...(search.q === undefined ? {} : { query: search.q }),
  ...(search.board === undefined ? {} : { board: search.board }),
});

const windowLabel = (search: HotSearch): string => HOT_WINDOW_LABELS.find((entry) => entry.window === search.window)?.label ?? '';

/** Only a ranking of one board has a room to follow; across boards the query refreshes on its timer. */
const BoardFollower = ({ board, params }: { readonly board: BoardSlug; readonly params: HotParams }) => {
  useBoardRefresh(board, params);
  return null;
};

const NO_KEYS: readonly unknown[] = [];

const HotPage = () => {
  const raw = Route.useSearch();
  const search = useMemo((): HotSearch => ({ ...raw, window: raw.window ?? DEFAULT_HOT_WINDOW }), [raw]);
  const params = useMemo(() => toParams(search), [search]);
  const navigate = useNavigate({ from: '/hot' });
  const handleQuery = useCallback(async (q: string) => navigate({ search: (prev) => ({ ...prev, q: q === '' ? undefined : q }) }), [navigate]);
  const handleBoard = useCallback(async (board: BoardSlug | undefined) => navigate({ search: (prev) => ({ ...prev, board }) }), [navigate]);
  const listKeys = useMemo(() => [search.window, search.q, search.board], [search]);
  return (
    <PageMain>
      <PageTitle>話題のスレッド</PageTitle>
      <section className={filterStyles.root} aria-label="絞り込み">
        <HotQueryForm key={search.q ?? ''} query={search.q ?? ''} onQuery={handleQuery} />
        <div className={filterStyles.row}>
          <HotWindowSwitch search={search} />
          <QueryBoundary fallback={<HotBoardFilterSkeleton />} resetKeys={NO_KEYS}>
            <HotBoardFilter board={search.board} onBoard={handleBoard} />
          </QueryBoundary>
        </div>
      </section>
      <QueryBoundary fallback={<HotListSkeleton />} resetKeys={listKeys}>
        <HotList params={params} label={`${windowLabel(search)}の勢い順`} />
      </QueryBoundary>
      {search.board === undefined ? null : <BoardFollower board={search.board} params={params} />}
    </PageMain>
  );
};

export const Route = createFileRoute('/hot')({
  validateSearch,
  loaderDeps: ({ search }) => ({ q: search.q, window: search.window ?? DEFAULT_HOT_WINDOW, board: search.board }),
  loader: async ({ context, deps }) => {
    await context.queryClient.query(hotQueryOptions(context.api, toParams(deps)));
    await context.queryClient.query(boardActivityQueryOptions(context.api));
  },
  head: () => ({ meta: [{ title: '話題のスレッド | bot-2ch' }] }),
  component: HotPage,
});
