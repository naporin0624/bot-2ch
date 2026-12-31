import { createFileRoute, useNavigate } from '@tanstack/react-router';
import { useCallback, useMemo } from 'react';
import { PageMain, PageTitle } from '../components/page-main';
import { QueryBoundary } from '../components/query-boundary';
import { searchQueryOptions } from '../features/api/queries';
import { tryOnce } from '../features/api/query-client';
import { isTooLong, validateSearch } from '../features/search/search-params';
import { QueryTooLong, SearchForm, SearchResults, SearchResultsSkeleton } from '../features/search/search-view';

const SearchPage = () => {
  const q = Route.useSearch({ select: (search) => search.q ?? '' });
  const board = Route.useSearch({ select: (search) => search.board });
  const navigate = useNavigate({ from: '/search' });
  const handleSearch = useCallback(async (query: string) => navigate({ search: (prev) => ({ ...prev, q: query }) }), [navigate]);
  const resetKeys = useMemo(() => [q, board], [q, board]);
  return (
    <PageMain>
      <PageTitle>Search</PageTitle>
      <SearchForm key={q} query={q} onSearch={handleSearch} />
      {isTooLong(q) ? <QueryTooLong /> : null}
      {q === '' || isTooLong(q) ? null : (
        <QueryBoundary fallback={<SearchResultsSkeleton />} resetKeys={resetKeys}>
          <SearchResults query={q} board={board} />
        </QueryBoundary>
      )}
    </PageMain>
  );
};

export const Route = createFileRoute('/search')({
  validateSearch,
  loaderDeps: ({ search }) => ({ q: search.q ?? '', board: search.board }),
  loader: async ({ context, deps }) => {
    if (deps.q === '' || isTooLong(deps.q)) return;
    await context.queryClient.query(tryOnce(searchQueryOptions(context.api, deps.q, deps.board)));
  },
  head: () => ({ meta: [{ title: 'Search | bot-2ch' }] }),
  component: SearchPage,
});
