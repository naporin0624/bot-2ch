import type { HotAfter } from '@bot-2ch/domain/hot-cursor';
import type { HotSort } from '@bot-2ch/domain/hot';
import type { BoardSlug, ThreadID } from '@bot-2ch/domain/model';
import { MAX_POSTS_PER_THREAD } from '@bot-2ch/domain/limits';
import type { DB } from './d1';
import { fromStorage } from './d1';
import type { HotFilter, HotRepository, HotRow } from './ports';

// The window's live posts are counted (and their latest taken) per thread from the covering posts_created_idx, then
// joined to open threads. INDEXED BY: otherwise the planner walks the primary key to skip the GROUP BY sort.
// Orders = domain `compareHot`; the keyset predicate continues a page strictly after ?5..?7 (specs/hot-paging.qnt).
const hotSQL = (seek: string, order: string) => `SELECT t.id, t.board_slug, t.title, t.post_count, c.last AS last_posted_at, c.n AS count
  FROM (SELECT thread_id, COUNT(*) AS n, MAX(created_at) AS last FROM posts INDEXED BY posts_created_idx
          WHERE created_at >= ?1 AND created_at <= ?2 AND deleted_at IS NULL GROUP BY thread_id) c
    JOIN threads t ON t.id = c.thread_id JOIN boards b ON b.slug = t.board_slug
  WHERE t.deleted_at IS NULL AND t.is_archived = 0 AND t.post_count < ${MAX_POSTS_PER_THREAD} AND b.deleted_at IS NULL
    AND (?3 IS NULL OR t.board_slug = ?3) AND (?4 IS NULL OR t.title LIKE ?4 ESCAPE '\\') AND ${seek}
  ORDER BY ${order} LIMIT ?8`;

export const HOT_MOMENTUM_SQL = hotSQL('(?5 IS NULL OR (c.n, c.last, t.id) < (?5, ?6, ?7))', 'c.n DESC, c.last DESC, t.id DESC');
export const HOT_LATEST_SQL = hotSQL('(?6 IS NULL OR (c.last, t.id) < (?6, ?7))', 'c.last DESC, t.id DESC');

const sqlOf = (sort: HotSort): string => {
  switch (sort) {
    case 'momentum':
      return HOT_MOMENTUM_SQL;
    case 'latest':
      return HOT_LATEST_SQL;
    default: {
      const _exhaustive: never = sort;
      return _exhaustive;
    }
  }
};

/** ?5 (count, momentum only), ?6 (latest post), ?7 (id); all null on the first page. */
const seekValues = (after: HotAfter | undefined): readonly [number | null, number | null, string | null] => {
  if (after === undefined) return [null, null, null];
  return [after.kind === 'momentum' ? after.count : null, after.lastPostedAt, after.id];
};

type Row = { readonly id: string; readonly board_slug: string; readonly title: string; readonly post_count: number; readonly last_posted_at: number; readonly count: number };

const toHotRow = (row: Row): HotRow => ({
  id: row.id as ThreadID,
  board: row.board_slug as BoardSlug,
  title: row.title,
  postCount: row.post_count,
  lastPostedAt: row.last_posted_at,
  count: row.count,
});

export const createHotRepository = (db: DB): HotRepository => {
  const d1 = db.$client;
  return {
    hot: (filter: HotFilter, sort, after, limit) =>
      fromStorage(
        d1
          .prepare(sqlOf(sort))
          .bind(filter.since, filter.until, filter.board ?? null, filter.titlePattern ?? null, ...seekValues(after), limit)
          .all<Row>(),
      ).map(({ results }) => results.map(toHotRow)),
  };
};
