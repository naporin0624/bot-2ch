import type { BoardSlug } from '@bot-2ch/domain/model';
import type { DB } from './d1';
import { fromStorage } from './d1';
import type { BoardActivity, BoardActivityRepository } from './ports';

type Row = {
  readonly slug: string;
  readonly title: string;
  readonly description: string;
  readonly created_at: number;
  readonly thread_count: number;
  readonly last_posted_at: number;
};

const toActivity = (row: Row): BoardActivity => ({
  board: { slug: row.slug as BoardSlug, title: row.title, description: row.description, createdAt: row.created_at },
  threadCount: row.thread_count,
  lastPostedAt: row.last_posted_at,
});

export const createBoardActivityRepository = (db: DB): BoardActivityRepository => {
  const d1 = db.$client;
  return {
    // Live threads only; a board without one is as recent as its creation.
    list: (limit) =>
      fromStorage(
        d1
          .prepare(
            `SELECT b.slug, b.title, b.description, b.created_at, COUNT(t.id) AS thread_count, COALESCE(MAX(t.last_posted_at), b.created_at) AS last_posted_at
             FROM boards b LEFT JOIN threads t ON t.board_slug = b.slug AND t.deleted_at IS NULL
             WHERE b.deleted_at IS NULL GROUP BY b.slug ORDER BY last_posted_at DESC, b.slug LIMIT ?1`,
          )
          .bind(limit)
          .all<Row>(),
      ).map(({ results }) => results.map(toActivity)),
  };
};
