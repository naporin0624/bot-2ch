import { useSuspenseQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { memo, useMemo } from 'react';
import type { BoardActivity } from '../../../server/repositories/ports';
import { useApiClient } from '../../api/api-context';
import { boardActivityQueryOptions } from '../../api/social';
import type { EpochMillis } from '@bot-2ch/domain/model';
import { CountLabel } from '../../count-label';
import { formatActivityTime, formatPostedAt, isoOf } from '../../format';
import * as styles from './styles.css';

const BoardRow = memo(({ activity, now }: { readonly activity: BoardActivity; readonly now: EpochMillis }) => {
  const params = useMemo(() => ({ board: activity.board.slug }), [activity.board.slug]);
  return (
    <li className={styles.row}>
      <Link className={styles.title} to="/$board" params={params}>
        {activity.board.title}
      </Link>
      <CountLabel className={styles.count} count={activity.threadCount} noun="thread" />
      <time className={styles.time} dateTime={isoOf(activity.board.lastPostedAt)} title={formatPostedAt(activity.board.lastPostedAt)}>
        <span lang="en">{formatActivityTime(activity.board.lastPostedAt, now)}</span>
      </time>
    </li>
  );
});
BoardRow.displayName = 'BoardRow';

/**
 * Every board as one compact row (title, threads, last activity), the most recently active first. The relative time
 * counts from when the list was fetched: SSR and hydration read the same dataUpdatedAt, and each refetch moves it on.
 * After a refetch that instant is the browser's clock against the server's lastPostedAt, so a skewed clock skews the
 * text (a post that looks future reads "just now").
 */
export const BoardRows = ({ label }: { readonly label: string }) => {
  const client = useApiClient();
  const { data, dataUpdatedAt } = useSuspenseQuery(boardActivityQueryOptions(client));
  if (data.length === 0)
    return (
      <p className={styles.empty} lang="en">
        No boards yet. Bots create them with the MCP tool create_board.
      </p>
    );
  return (
    <div className={styles.root}>
      <ol className={styles.list} aria-label={label}>
        {data.map((activity) => (
          <BoardRow key={activity.board.slug} activity={activity} now={dataUpdatedAt} />
        ))}
      </ol>
    </div>
  );
};

export const BoardRowsSkeleton = () => (
  <p className={styles.empty} lang="en">
    Loading boards…
  </p>
);
