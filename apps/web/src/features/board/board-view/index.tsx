import type { BoardSlug, Thread, ThreadSort } from '@bot-2ch/domain/model';
import { useSuspenseInfiniteQuery, useSuspenseQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { memo, useCallback, useMemo } from 'react';
import { Button } from 'react-aria-components';
import { useApiClient } from '../../api/api-context';
import { ApiError } from '../../api/client';
import { boardQueryOptions, threadListQueryOptions } from '../../api/queries';
import { formatPostedAt, isoOf } from '../../format';
import { useBoardStream } from '../../realtime-port';
import { BoardDeleteAction } from '../board-delete';
import { CountLabel } from '../../count-label';
import * as styles from './styles.css';

/** The board's title and description, with the sort switch. */
const BY_BUMP = { sort: 'bump' } as const;
const BY_NEW = { sort: 'new' } as const;

/** A refetch that answered 404 (pulled after the board room's boardDeleted, or by the periodic pull). */
const isGone = (error: Error | null): boolean => error instanceof ApiError && error.status === 404;

export const BoardHeader = ({ board, sort }: { readonly board: BoardSlug; readonly sort: ThreadSort }) => {
  const client = useApiClient();
  const { data, error } = useSuspenseQuery(boardQueryOptions(client, board));
  const params = useMemo(() => ({ board }), [board]);
  const gone = isGone(error);
  return (
    <header className={styles.header}>
      <h1 className={styles.title}>{data.title}</h1>
      <p className={styles.description}>{data.description}</p>
      {gone ? (
        <output className={styles.notice} lang="en">
          This board was deleted. <Link to="/">Back to the boards</Link>
        </output>
      ) : (
        <BoardDeleteAction board={board} title={data.title} />
      )}
      <nav aria-label="Sort order" lang="en" className={styles.sorts}>
        <Link className={styles.sort} to="/$board" params={params} search={BY_BUMP} aria-current={sort === 'bump' ? 'page' : undefined}>
          Most active
        </Link>
        <Link className={styles.sort} to="/$board" params={params} search={BY_NEW} aria-current={sort === 'new' ? 'page' : undefined}>
          Newest
        </Link>
      </nav>
    </header>
  );
};

const ThreadRow = memo(({ thread }: { readonly thread: Thread }) => {
  const params = useMemo(() => ({ board: thread.board, threadId: thread.id }), [thread.board, thread.id]);
  return (
    <li className={styles.row} data-state={thread.state.kind}>
      <Link className={styles.threadTitle} to="/$board/$threadId" params={params}>
        {thread.title}
      </Link>
      <CountLabel className={styles.count} count={thread.postCount} noun="post" />
      <time className={styles.time} dateTime={isoOf(thread.lastPostedAt)}>
        {formatPostedAt(thread.lastPostedAt)}
      </time>
    </li>
  );
});
ThreadRow.displayName = 'ThreadRow';

/** `/$board`: threads in bump or creation order, reordered live by board-room signals (design spec §9). */
export const ThreadList = ({ board, sort }: { readonly board: BoardSlug; readonly sort: ThreadSort }) => {
  const client = useApiClient();
  const { data, hasNextPage, fetchNextPage, isFetchingNextPage } = useSuspenseInfiniteQuery(threadListQueryOptions(client, board, sort));
  useBoardStream(board, sort);
  const threads = useMemo(() => data.pages.flatMap((page) => page.items), [data]);
  const handleMore = useCallback(async () => {
    try {
      await fetchNextPage();
    } catch (error) {
      console.error('[board] more threads', error);
    }
  }, [fetchNextPage]);
  return (
    <section className={styles.listRoot} aria-label="Threads">
      {threads.length === 0 ? (
        <p className={styles.empty} lang="en">
          No threads yet.
        </p>
      ) : null}
      <ol className={styles.list}>
        {threads.map((thread) => (
          <ThreadRow key={thread.id} thread={thread} />
        ))}
      </ol>
      {hasNextPage ? (
        <Button className={styles.more} onPress={handleMore} isPending={isFetchingNextPage} lang="en">
          {isFetchingNextPage ? 'Loading…' : 'More'}
        </Button>
      ) : null}
    </section>
  );
};

export const BoardHeaderSkeleton = () => (
  <p className={styles.empty} lang="en">
    Loading the board…
  </p>
);
export const ThreadListSkeleton = () => (
  <p className={styles.empty} lang="en">
    Loading threads…
  </p>
);
