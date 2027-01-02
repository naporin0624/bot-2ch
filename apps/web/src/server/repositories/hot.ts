import type { HotCandidate } from '@bot-2ch/domain/hot';
import { MAX_POSTS_PER_THREAD } from '@bot-2ch/domain/limits';
import type { BoardSlug, ThreadID } from '@bot-2ch/domain/model';
import { countedThreads } from './counts-sql';
import type { DB } from './d1';
import { fromStorage, prepare } from './d1';
import type { HotFilter, HotRepository, HotRow } from './ports';
import { allOf, fragment } from './sql';
import type { Fragment } from './sql';
import { titleFilter } from './threads-sql';

/** CROSS JOIN: the counted threads drive, so only their rows are read. The domain ranks (`compareHot`, specs/hot-paging.qnt). */
export const openThreadsSQL = (candidates: readonly HotCandidate[], { board, title }: HotFilter): Fragment => {
  const counted = countedThreads(candidates);
  const where = allOf([
    fragment(`t.deleted_at IS NULL AND t.is_archived = 0 AND t.post_count < ${MAX_POSTS_PER_THREAD} AND b.deleted_at IS NULL`),
    board === undefined ? undefined : fragment('t.board_slug = ?', board),
    title === undefined ? undefined : titleFilter(title),
  ]);
  return {
    sql:
      `WITH ${counted.sql} SELECT t.id, t.board_slug AS board, t.title, t.post_count AS postCount, c.last AS lastPostedAt, c.n AS count ` +
      `FROM counted c CROSS JOIN threads t ON t.id = c.id JOIN boards b ON b.slug = t.board_slug WHERE ${where.sql}`,
    binds: [...counted.binds, ...where.binds],
  };
};

type Row = { readonly id: string; readonly board: string; readonly title: string; readonly postCount: number; readonly lastPostedAt: number; readonly count: number };

const toHotRow = (row: Row): HotRow => ({ ...row, id: row.id as ThreadID, board: row.board as BoardSlug });

export const createHotRepository = (db: DB): HotRepository => ({
  open: (candidates, filter) => {
    const { sql, binds } = openThreadsSQL(candidates, filter);
    return fromStorage(prepare(db.$client, sql, binds).all<Row>()).map(({ results }) => results.map(toHotRow));
  },
});
