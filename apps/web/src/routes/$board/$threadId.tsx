import type { ThreadID } from '@bot-2ch/domain/model';
import { boardSlugSchema, threadIDSchema } from '@bot-2ch/domain/schemas';
import { createFileRoute } from '@tanstack/react-router';
import { useMemo } from 'react';
import { PageMain } from '../../components/page-main';
import { QueryBoundary } from '../../components/query-boundary';
import { threadPostsQueryOptions } from '../../features/api/queries';
import { pageTitle, parseOrNotFound, rethrowNotFound } from '../../features/route/page';
import { latestThread } from '../../features/thread/cache';
import { ThreadSkeleton, ThreadView } from '../../features/thread/thread-view';
import type { RouterContext } from '../../router';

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

const loadTitle = async (context: RouterContext, threadID: ThreadID): Promise<{ readonly title: string | undefined }> => {
  try {
    const data = await context.queryClient.infiniteQuery(threadPostsQueryOptions(context.api, threadID));
    return { title: latestThread(data)?.title };
  } catch (error) {
    return rethrowNotFound(error);
  }
};

export const Route = createFileRoute('/$board/$threadId')({
  params: {
    parse: (raw) => ({ board: parseOrNotFound(boardSlugSchema, raw.board), threadId: parseOrNotFound(threadIDSchema, raw.threadId) }),
    stringify: ({ board, threadId }) => ({ board, threadId }),
  },
  loader: async ({ context, params }) => loadTitle(context, params.threadId),
  head: ({ loaderData }) => ({ meta: [{ title: pageTitle(loaderData?.title) }] }),
  component: ThreadPage,
});
