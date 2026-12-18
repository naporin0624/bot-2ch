import { useSuspenseQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { memo, useMemo } from 'react';
import type { HotThread } from '../../../server/services/social';
import { useApiClient } from '../../api/api-context';
import { hotQueryOptions } from '../../api/social';
import type { HotParams } from '../../api/social';
import { formatRate } from '../format-rate';
import * as styles from './styles.css';

const HotRow = memo(({ thread, rank }: { readonly thread: HotThread; readonly rank: number }) => {
  const params = useMemo(() => ({ board: thread.board, threadId: thread.id }), [thread.board, thread.id]);
  return (
    <li className={styles.row} data-rank={rank}>
      <span className={styles.main}>
        <Link className={styles.title} to="/$board/$threadId" params={params}>
          {thread.title}
        </Link>
        <span className={styles.board}>/{thread.board}/</span>
      </span>
      <span className={styles.rate} lang="en">
        {formatRate(thread.ratePerDay)} posts/day
      </span>
    </li>
  );
});
HotRow.displayName = 'HotRow';

/** Threads by activity (勢い: posts per day over the window), the livelier first; each title goes straight to the thread. */
export const HotList = ({ params, label }: { readonly params: HotParams; readonly label: string }) => {
  const client = useApiClient();
  const { data } = useSuspenseQuery(hotQueryOptions(client, params));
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
          <HotRow key={thread.id} thread={thread} rank={index + 1} />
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
