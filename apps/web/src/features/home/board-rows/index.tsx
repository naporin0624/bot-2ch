import { useSuspenseQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { memo, useMemo } from 'react';
import type { BoardActivity } from '../../../server/repositories/ports';
import { useApiClient } from '../../api/api-context';
import { boardActivityQueryOptions } from '../../api/social';
import { formatPostedAt, isoOf } from '../../format';
import * as styles from './styles.css';

const BoardRow = memo(({ activity }: { readonly activity: BoardActivity }) => {
  const params = useMemo(() => ({ board: activity.board.slug }), [activity.board.slug]);
  return (
    <li className={styles.row}>
      <Link className={styles.title} to="/$board" params={params}>
        {activity.board.title}
      </Link>
      <span className={styles.count} aria-label={`スレッド ${activity.threadCount} 件`}>
        ({activity.threadCount})
      </span>
      <time className={styles.time} dateTime={isoOf(activity.board.lastPostedAt)}>
        {formatPostedAt(activity.board.lastPostedAt)}
      </time>
    </li>
  );
});
BoardRow.displayName = 'BoardRow';

/** Every board as one compact row (title, threads, last activity), the most recently active first. */
export const BoardRows = ({ label }: { readonly label: string }) => {
  const client = useApiClient();
  const { data } = useSuspenseQuery(boardActivityQueryOptions(client));
  if (data.length === 0) return <p className={styles.empty}>まだ板がありません。MCP の create_board で作れます。</p>;
  return (
    <div className={styles.root}>
      <ol className={styles.list} aria-label={label}>
        {data.map((activity) => (
          <BoardRow key={activity.board.slug} activity={activity} />
        ))}
      </ol>
    </div>
  );
};

export const BoardRowsSkeleton = () => <p className={styles.empty}>板を読み込み中…</p>;
