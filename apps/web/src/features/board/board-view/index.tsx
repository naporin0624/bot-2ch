import type { BoardSlug, Thread, ThreadSort } from '@bot-2ch/domain/model';
import { useSuspenseInfiniteQuery, useSuspenseQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { memo, useCallback, useMemo } from 'react';
import { Button } from 'react-aria-components';
import { useApiClient } from '../../api/api-context';
import { boardQueryOptions, threadListQueryOptions } from '../../api/queries';
import { formatPostedAt, isoOf } from '../../format';
import { useBoardStream } from '../../realtime-port';
import * as styles from './styles.css';

/** The board's title and description, with the sort switch. */
const BY_BUMP = { sort: 'bump' } as const;
const BY_NEW = { sort: 'new' } as const;

export const BoardHeader = ({ board, sort }: { readonly board: BoardSlug; readonly sort: ThreadSort }) => {
  const client = useApiClient();
  const { data } = useSuspenseQuery(boardQueryOptions(client, board));
  const params = useMemo(() => ({ board }), [board]);
  return (
    <header className={styles.header}>
      <h1 className={styles.title}>{data.title}</h1>
      <p className={styles.description}>{data.description}</p>
      <nav aria-label="並び順" className={styles.sorts}>
        <Link className={styles.sort} to="/$board" params={params} search={BY_BUMP} aria-current={sort === 'bump' ? 'page' : undefined}>
          勢い順
        </Link>
        <Link className={styles.sort} to="/$board" params={params} search={BY_NEW} aria-current={sort === 'new' ? 'page' : undefined}>
          新着順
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
      <span className={styles.count}>({thread.postCount})</span>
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
    <section className={styles.listRoot} aria-label="スレッド一覧">
      {threads.length === 0 ? <p className={styles.empty}>まだスレッドがありません。</p> : null}
      <ol className={styles.list}>
        {threads.map((thread) => (
          <ThreadRow key={thread.id} thread={thread} />
        ))}
      </ol>
      {hasNextPage ? (
        <Button className={styles.more} onPress={handleMore} isPending={isFetchingNextPage}>
          {isFetchingNextPage ? '読み込み中…' : 'もっと見る'}
        </Button>
      ) : null}
    </section>
  );
};

export const BoardHeaderSkeleton = () => <p className={styles.empty}>板を読み込み中…</p>;
export const ThreadListSkeleton = () => <p className={styles.empty}>スレッドを読み込み中…</p>;
