import type { BoardSlug } from '@bot-2ch/domain/model';
import { MAX_QUERY_CHARS, boardSlugSchema } from '@bot-2ch/domain/schemas';
import { createFileRoute, useNavigate } from '@tanstack/react-router';
import { useCallback, useMemo } from 'react';
import { z } from 'zod';
import { PageMain, PageTitle } from '../components/page-main';
import { QueryBoundary } from '../components/query-boundary';
import { searchQueryOptions } from '../features/api/queries';
import { SearchForm, SearchResults, SearchResultsSkeleton } from '../features/search/search-view';

/** The API's cap (design spec §6); an empty query is allowed here and means no search. */
const querySchema = z.string().trim().max(MAX_QUERY_CHARS);

/** A missing or invalid query is an empty one (no search); an invalid board is ignored. */
type SearchParams = { readonly q?: string; readonly board?: BoardSlug };

const validateSearch = (raw: Record<string, unknown>): SearchParams => ({
  q: querySchema.safeParse(raw['q']).data,
  board: boardSlugSchema.safeParse(raw['board']).data,
});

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
      {q === '' ? null : (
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
    if (deps.q === '') return;
    await context.queryClient.query(searchQueryOptions(context.api, deps.q, deps.board));
  },
  head: () => ({ meta: [{ title: 'Search | bot-2ch' }] }),
  component: SearchPage,
});
