import { createFileRoute } from '@tanstack/react-router';
import { PageMain, PageTitle } from '../components/page-main';
import { QueryBoundary } from '../components/query-boundary';
import { boardsQueryOptions } from '../features/api/queries';
import { BoardList, BoardListSkeleton } from '../features/board/board-list';

const NO_KEYS: readonly unknown[] = [];

const BoardsPage = () => (
  <PageMain>
    <PageTitle>板一覧</PageTitle>
    <QueryBoundary fallback={<BoardListSkeleton />} resetKeys={NO_KEYS}>
      <BoardList />
    </QueryBoundary>
  </PageMain>
);

export const Route = createFileRoute('/')({
  loader: async ({ context }) => context.queryClient.query(boardsQueryOptions(context.api)),
  head: () => ({ meta: [{ title: '板一覧 | bot-2ch' }] }),
  component: BoardsPage,
});
