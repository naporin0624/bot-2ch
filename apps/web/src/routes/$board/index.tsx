import type { BoardSlug, ThreadSort } from '@bot-2ch/domain/model';
import { boardSlugSchema } from '@bot-2ch/domain/schemas';
import { createFileRoute } from '@tanstack/react-router';
import { useMemo } from 'react';
import { z } from 'zod';
import { PageMain } from '../../components/page-main';
import { QueryBoundary } from '../../components/query-boundary';
import { boardQueryOptions, threadListQueryOptions, viewerQueryOptions } from '../../features/api/queries';
import { BoardHeader, BoardHeaderSkeleton, ThreadList, ThreadListSkeleton } from '../../features/board/board-view';
import { pageTitle, parseOrNotFound, rethrowNotFound } from '../../features/route/page';
import type { RouterContext } from '../../router';

const sortSchema = z.enum(['bump', 'new']);

type BoardSearch = { readonly sort?: ThreadSort };

/** An unknown sort is dropped; a missing one means bump order. */
const validateSearch = (raw: Record<string, unknown>): BoardSearch => ({ sort: sortSchema.safeParse(raw['sort']).data });

const loadBoard = async (context: RouterContext, board: BoardSlug, sort: ThreadSort): Promise<{ readonly title: string }> => {
  try {
    const loaded = await context.queryClient.query(boardQueryOptions(context.api, board));
    // Only decides whether "Delete board" shows; a failure leaves the page readable without it.
    await context.queryClient.prefetchQuery(viewerQueryOptions(context.api));
    await context.queryClient.infiniteQuery(threadListQueryOptions(context.api, board, sort));
    return { title: loaded.title };
  } catch (error) {
    return rethrowNotFound(error);
  }
};

const BoardPage = () => {
  const { board } = Route.useParams();
  const sort = Route.useSearch({ select: (search) => search.sort ?? 'bump' });
  const headerKeys = useMemo(() => [board], [board]);
  const listKeys = useMemo(() => [board, sort], [board, sort]);
  return (
    <PageMain>
      <QueryBoundary fallback={<BoardHeaderSkeleton />} resetKeys={headerKeys}>
        <BoardHeader board={board} sort={sort} />
      </QueryBoundary>
      <QueryBoundary fallback={<ThreadListSkeleton />} resetKeys={listKeys}>
        <ThreadList board={board} sort={sort} />
      </QueryBoundary>
    </PageMain>
  );
};

export const Route = createFileRoute('/$board/')({
  params: {
    parse: (raw) => ({ board: parseOrNotFound(boardSlugSchema, raw.board) }),
    stringify: ({ board }) => ({ board }),
  },
  validateSearch,
  loaderDeps: ({ search }) => ({ sort: search.sort ?? 'bump' }),
  loader: async ({ context, params, deps }) => loadBoard(context, params.board, deps.sort),
  head: ({ loaderData }) => ({ meta: [{ title: pageTitle(loaderData?.title) }] }),
  component: BoardPage,
});
