import type { BoardSlug } from '@bot-2ch/domain/model';
import { createFileRoute, useNavigate } from '@tanstack/react-router';
import { useCallback, useMemo } from 'react';
import { PageMain, PageTitle } from '../components/page-main';
import { QueryBoundary } from '../components/query-boundary';
import { loadHot } from '../features/api/page-blocks';
import type { HotParams } from '../features/api/social';
import { HotBoardFilter, HotBoardFilterSkeleton, HotQueryForm, HotWindowSwitch } from '../features/hot/hot-filters';
import * as filterStyles from '../features/hot/hot-filters/styles.css';
import { HotList, HotListSkeleton } from '../features/hot/hot-list';
import type { HotSort } from '@bot-2ch/domain/hot';
import { followedBoard, hotListLabel, resolveHotSearch, sortSearch, toHotParams, validateHotSearch } from '../features/hot/hot-search';
import { HotSortSwitch } from '../features/hot/hot-sort-switch';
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
  const handleSort = useCallback(async (sort: HotSort) => navigate({ search: (prev) => ({ ...prev, sort: sortSearch(sort) }) }), [navigate]);
  const listKeys = useMemo(() => [search.window, search.sort, search.q, search.board], [search]);
  return (
    <PageMain>
      <PageTitle>Hot threads</PageTitle>
      <section className={filterStyles.root} aria-label="Filters">
        <HotQueryForm key={search.q ?? ''} query={search.q ?? ''} onQuery={handleQuery} />
        <div className={filterStyles.row}>
          <div className={filterStyles.switches}>
            <HotSortSwitch sort={search.sort} onSort={handleSort} />
            <HotWindowSwitch search={search} />
          </div>
          <QueryBoundary fallback={<HotBoardFilterSkeleton />} resetKeys={NO_KEYS}>
            <HotBoardFilter board={search.board} onBoard={handleBoard} />
          </QueryBoundary>
        </div>
      </section>
      <QueryBoundary fallback={<HotListSkeleton />} resetKeys={listKeys}>
        <HotList params={params} label={hotListLabel(search.sort, search.window)} />
      </QueryBoundary>
      {followed === undefined ? null : <BoardFollower board={followed} params={params} />}
    </PageMain>
  );
};

export const Route = createFileRoute('/hot')({
  validateSearch: validateHotSearch,
  loaderDeps: ({ search }) => resolveHotSearch(search),
  loader: async ({ context, deps }) => loadHot(context, toHotParams(deps)),
  head: () => ({ meta: [{ title: 'Hot threads | bot-2ch' }] }),
  component: HotPage,
});
