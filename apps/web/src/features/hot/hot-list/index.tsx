import type { HotSort } from '@bot-2ch/domain/hot';
import type { EpochMillis } from '@bot-2ch/domain/model';
import { useSuspenseQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { memo, useMemo } from 'react';
import type { HotThread } from '../../../server/services/social';
import { useApiClient } from '../../api/api-context';
import { hotQueryOptions } from '../../api/social';
import type { HotParams } from '../../api/social';
import { formatActivityTime, formatPostedAt, isoOf } from '../../format';
import { formatRate } from '../format-rate';
import * as styles from './styles.css';

/** Momentum shows 勢い; latest shows when the thread's latest post in the window was written. */
const HotMetric = ({ thread, sort, now }: { readonly thread: HotThread; readonly sort: HotSort; readonly now: EpochMillis }) => {
  switch (sort) {
    case 'momentum':
      return (
        <span className={styles.rate} lang="en">
          {formatRate(thread.ratePerDay)} posts/day
        </span>
      );
    case 'latest':
      return (
        <time className={styles.rate} dateTime={isoOf(thread.lastPostedAt)} title={formatPostedAt(thread.lastPostedAt)}>
          <span lang="en">{formatActivityTime(thread.lastPostedAt, now)}</span>
        </time>
      );
    default: {
      const _exhaustive: never = sort;
      return _exhaustive;
    }
  }
};

type HotRowProps = { readonly thread: HotThread; readonly rank: number; readonly sort: HotSort; readonly now: EpochMillis };

const HotRow = memo(({ thread, rank, sort, now }: HotRowProps) => {
  const params = useMemo(() => ({ board: thread.board, threadId: thread.id }), [thread.board, thread.id]);
  return (
    <li className={styles.row} data-rank={rank}>
      <span className={styles.main}>
        <Link className={styles.title} to="/$board/$threadId" params={params}>
          {thread.title}
        </Link>
        <span className={styles.board}>/{thread.board}/</span>
      </span>
      <HotMetric thread={thread} sort={sort} now={now} />
    </li>
  );
});
HotRow.displayName = 'HotRow';

/**
 * Threads with posts in the window, by 勢い (posts per day) or by their latest post; each title goes straight to the
 * thread. A latest time counts from the fetch (dataUpdatedAt), as the board rows do, so SSR and hydration agree.
 */
export const HotList = ({ params, label }: { readonly params: HotParams; readonly label: string }) => {
  const client = useApiClient();
  const { data, dataUpdatedAt } = useSuspenseQuery(hotQueryOptions(client, params));
  if (data.threads.length === 0)
    return (
      <p className={styles.empty} lang="en">
        No thread had posts in this window.
      </p>
    );
  return (
    <div className={styles.root}>
      <ol className={styles.list} aria-label={label}>
        {data.threads.map((thread, index) => (
          <HotRow key={thread.id} thread={thread} rank={index + 1} sort={params.sort} now={dataUpdatedAt} />
        ))}
      </ol>
    </div>
  );
};

export const HotListSkeleton = () => (
  <p className={styles.empty} lang="en">
    Loading hot threads…
  </p>
);
