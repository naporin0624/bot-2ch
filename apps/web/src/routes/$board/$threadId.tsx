import { boardSlugSchema, threadIDSchema } from '@bot-2ch/domain/schemas';
import { createFileRoute } from '@tanstack/react-router';
import { useMemo } from 'react';
import { PageMain } from '../../components/page-main';
import { QueryBoundary } from '../../components/query-boundary';
import { threadPostsQueryOptions } from '../../features/api/queries';
import { ThreadSkeleton, ThreadView } from '../../features/thread/thread-view';

// key: the follow driver is built from the first render's posts, so another thread gets a fresh view.
const ThreadPage = () => {
  const { threadId } = Route.useParams();
  const resetKeys = useMemo(() => [threadId], [threadId]);
  return (
    <PageMain>
      <QueryBoundary fallback={<ThreadSkeleton />} resetKeys={resetKeys}>
        <ThreadView key={threadId} threadID={threadId} />
      </QueryBoundary>
    </PageMain>
  );
};

export const Route = createFileRoute('/$board/$threadId')({
  params: {
    parse: (raw) => ({ board: boardSlugSchema.parse(raw.board), threadId: threadIDSchema.parse(raw.threadId) }),
    stringify: ({ board, threadId }) => ({ board, threadId }),
  },
  loader: async ({ context, params }) => {
    await context.queryClient.infiniteQuery(threadPostsQueryOptions(context.api, params.threadId));
  },
  component: ThreadPage,
});
