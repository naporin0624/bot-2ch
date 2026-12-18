import type { BoardSlug, ThreadID } from '@bot-2ch/domain/model';
import { MAX_POSTS_PER_THREAD } from '@bot-2ch/domain/limits';
import type { DB } from './d1';
import { fromStorage } from './d1';
import type { HotRepository, HotRow } from './ports';

// The window's live posts are counted per thread from the covering posts_created_idx, then joined to open threads.
// INDEXED BY: otherwise the planner walks the primary key to skip the GROUP BY sort. Order = domain `compareHot`.
export const HOT_SQL = `SELECT t.id, t.board_slug, t.title, t.post_count, t.last_posted_at, c.n AS count
  FROM (SELECT thread_id, COUNT(*) AS n FROM posts INDEXED BY posts_created_idx WHERE created_at >= ?1 AND deleted_at IS NULL GROUP BY thread_id) c
    JOIN threads t ON t.id = c.thread_id JOIN boards b ON b.slug = t.board_slug
  WHERE t.deleted_at IS NULL AND t.is_archived = 0 AND t.post_count < ${MAX_POSTS_PER_THREAD} AND b.deleted_at IS NULL
    AND (?2 IS NULL OR t.board_slug = ?2) AND (?3 IS NULL OR t.title LIKE ?3 ESCAPE '\\')
  ORDER BY c.n DESC, t.last_posted_at DESC, t.id DESC LIMIT ?4`;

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
    hot: (filter, limit) =>
      fromStorage(
        d1
          .prepare(HOT_SQL)
          .bind(filter.since, filter.board ?? null, filter.titlePattern ?? null, limit)
          .all<Row>(),
      ).map(({ results }) => results.map(toHotRow)),
  };
};
