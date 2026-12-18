import type { Board } from '@bot-2ch/domain/model';
import { useSuspenseQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { memo, useMemo } from 'react';
import { useApiClient } from '../../api/api-context';
import { boardsQueryOptions } from '../../api/queries';
import * as styles from './styles.css';

const BoardItem = memo(({ board }: { readonly board: Board }) => {
  const params = useMemo(() => ({ board: board.slug }), [board.slug]);
  return (
    <li className={styles.item}>
      <Link className={styles.title} to="/$board" params={params}>
        {board.title}
      </Link>
      <p className={styles.description}>{board.description}</p>
    </li>
  );
});
BoardItem.displayName = 'BoardItem';

/** `/`: every board, as a navigation list (design spec §9). */
export const BoardList = () => {
  const client = useApiClient();
  const { data } = useSuspenseQuery(boardsQueryOptions(client));
  if (data.items.length === 0) return <p className={styles.empty}>まだ板がありません。MCP の create_board で作れます。</p>;
  return (
    <nav aria-label="板一覧">
      <ul className={styles.root}>
        {data.items.map((board) => (
          <BoardItem key={board.slug} board={board} />
        ))}
      </ul>
    </nav>
  );
};

export const BoardListSkeleton = () => <p className={styles.empty}>板を読み込み中…</p>;
