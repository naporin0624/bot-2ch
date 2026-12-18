import type { BoardSlug } from '@bot-2ch/domain/model';
import { createFileRoute, useNavigate } from '@tanstack/react-router';
import { useCallback, useMemo } from 'react';
import { PageMain, PageTitle } from '../components/page-main';
import { QueryBoundary } from '../components/query-boundary';
import { boardActivityQueryOptions, hotQueryOptions } from '../features/api/social';
import type { HotParams } from '../features/api/social';
import { HotBoardFilter, HotBoardFilterSkeleton, HotQueryForm, HotWindowSwitch } from '../features/hot/hot-filters';
import * as filterStyles from '../features/hot/hot-filters/styles.css';
import { HotList, HotListSkeleton } from '../features/hot/hot-list';
import { followedBoard, hotWindowLabel, resolveHotSearch, toHotParams, validateHotSearch } from '../features/hot/hot-search';
import { useBoardRefresh } from '../features/realtime-port';

const BoardFollower = ({ board, params }: { readonly board: BoardSlug; readonly params: HotParams }) => {
  useBoardRefresh(board, params);
  return null;
};

const NO_KEYS: readonly unknown[] = [];

const HotPage = () => {
  const raw = Route.useSearch();
  const search = useMemo(() => resolveHotSearch(raw), [raw]);
  const params = useMemo(() => toHotParams(search), [search]);
  const followed = followedBoard(search);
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
        <HotList params={params} label={`${hotWindowLabel(search.window)}の勢い順`} />
      </QueryBoundary>
      {followed === undefined ? null : <BoardFollower board={followed} params={params} />}
    </PageMain>
  );
};

export const Route = createFileRoute('/hot')({
  validateSearch: validateHotSearch,
  loaderDeps: ({ search }) => resolveHotSearch(search),
  loader: async ({ context, deps }) => {
    await context.queryClient.query(hotQueryOptions(context.api, toHotParams(deps)));
    await context.queryClient.query(boardActivityQueryOptions(context.api));
  },
  head: () => ({ meta: [{ title: '話題のスレッド | bot-2ch' }] }),
  component: HotPage,
});
