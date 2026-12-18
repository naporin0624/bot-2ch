import type { BoardSlug } from '@bot-2ch/domain/model';
import type { DB } from './d1';
import { fromStorage } from './d1';
import type { BoardActivity, BoardActivityRepository } from './ports';

type Row = {
  readonly slug: string;
  readonly title: string;
  readonly description: string;
  readonly created_at: number;
  readonly last_posted_at: number;
  readonly thread_count: number;
};

const toActivity = (row: Row): BoardActivity => ({
  board: { slug: row.slug as BoardSlug, title: row.title, description: row.description, createdAt: row.created_at, lastPostedAt: row.last_posted_at },
  threadCount: row.thread_count,
});

/** ?1 limit. Boards by their activity (boards_bump_idx, kept by the threads triggers of 0005), live threads counted per row. */
export const BOARD_ACTIVITY_SQL = `SELECT b.slug, b.title, b.description, b.created_at, b.last_posted_at,
  (SELECT COUNT(*) FROM threads t WHERE t.board_slug = b.slug AND t.deleted_at IS NULL) AS thread_count
  FROM boards b INDEXED BY boards_bump_idx WHERE b.deleted_at IS NULL ORDER BY b.last_posted_at DESC, b.slug DESC LIMIT ?1`;

export const createBoardActivityRepository = (db: DB): BoardActivityRepository => ({
  list: (limit) => fromStorage(db.$client.prepare(BOARD_ACTIVITY_SQL).bind(limit).all<Row>()).map(({ results }) => results.map(toActivity)),
});
