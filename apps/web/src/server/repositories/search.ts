import type { BoardSlug, PostNo, ThreadID } from '@bot-2ch/domain/model';
import type { DB } from './d1';
import { fromStorage } from './d1';
import type { ChangeRow, SearchRepository, SearchRow, UpdatesRepository } from './ports';

type HitRow = { readonly thread_id: string; readonly board_slug: string; readonly no: number; readonly title: string; readonly excerpt: string; readonly score: number };

const toHit = (row: HitRow): SearchRow => ({
  threadID: row.thread_id as ThreadID,
  board: row.board_slug as BoardSlug,
  no: row.no as PostNo,
  title: row.title,
  excerpt: row.excerpt,
  score: row.score,
});

/** Live post, thread and board (FTS drops deleted rows through triggers; LIKE has to check itself). */
const LIVE = 'p.deleted_at IS NULL AND t.deleted_at IS NULL AND b.deleted_at IS NULL';

export const createSearchRepository = (db: DB): SearchRepository => {
  const d1 = db.$client;
  return {
    // bm25 is lower for better matches; the score is its negation so higher is better.
    fullText: (phrase, board, limit) =>
      fromStorage(
        d1
          .prepare(
            `SELECT f.thread_id, f.board_slug, f.no, t.title, p.excerpt, -bm25(posts_fts) AS score
             FROM posts_fts f JOIN posts p ON p.seq = f.rowid JOIN threads t ON t.id = p.thread_id JOIN boards b ON b.slug = t.board_slug
             WHERE posts_fts MATCH ?1 AND (?2 IS NULL OR f.board_slug = ?2) AND ${LIVE}
             ORDER BY bm25(posts_fts) LIMIT ?3`,
          )
          .bind(phrase, board ?? null, limit)
          .all<HitRow>(),
      ).map(({ results }) => results.map(toHit)),
    substring: (text, board, since, limit) =>
      fromStorage(
        d1
          .prepare(
            `SELECT p.thread_id, t.board_slug, p.no, t.title, p.excerpt, 0 AS score
             FROM posts p JOIN threads t ON t.id = p.thread_id JOIN boards b ON b.slug = t.board_slug
             WHERE p.excerpt LIKE ?1 ESCAPE '\\' AND (?2 IS NULL OR t.board_slug = ?2) AND p.created_at >= ?3 AND ${LIVE}
             ORDER BY p.seq DESC LIMIT ?4`,
          )
          .bind(text, board ?? null, since, limit)
          .all<HitRow>(),
      ).map(({ results }) => results.map(toHit)),
  };
};

type ChangeRowRaw = { readonly seq: number; readonly thread_id: string; readonly board_slug: string; readonly title: string; readonly no: number };

export const createUpdatesRepository = (db: DB): UpdatesRepository => {
  const d1 = db.$client;
  return {
    // One batch is one snapshot: max(seq) and the rows agree, so nothing committed in between is skipped.
    changesSince: (since, board, limit) =>
      fromStorage(
        d1.batch([
          d1
            .prepare(
              `SELECT p.seq, p.thread_id, t.board_slug, t.title, p.no
               FROM posts p JOIN threads t ON t.id = p.thread_id JOIN boards b ON b.slug = t.board_slug
               WHERE p.seq > ?1 AND (?2 IS NULL OR t.board_slug = ?2) AND t.deleted_at IS NULL AND b.deleted_at IS NULL
               ORDER BY p.seq LIMIT ?3`,
            )
            .bind(since, board ?? null, limit),
          d1.prepare('SELECT COALESCE(MAX(seq), 0) AS max_seq FROM posts'),
        ]),
      ).map(([rows, max]) => ({
        rows: ((rows?.results ?? []) as readonly ChangeRowRaw[]).map(
          (row): ChangeRow => ({ seq: row.seq, threadID: row.thread_id as ThreadID, board: row.board_slug as BoardSlug, title: row.title, no: row.no as PostNo }),
        ),
        maxSeq: ((max?.results ?? [])[0] as { max_seq: number } | undefined)?.max_seq ?? 0,
      })),
  };
};
