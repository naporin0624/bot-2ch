import type { BoardSlug, PostNo, ThreadID } from '@bot-2ch/domain/model';
import type { DB } from './d1';
import { fromStorage, prepare } from './d1';
import type { ChangeRow, SearchPageQuery, SearchRepository, SearchRow, UpdatesRepository } from './ports';
import { fullTextSource, searchSQL, substringSource } from './search-sql';
import type { Source } from './search-sql';

type HitRow = {
  readonly seq: number;
  readonly thread_id: string;
  readonly board_slug: string;
  readonly no: number;
  readonly title: string;
  readonly excerpt: string;
  readonly score: number;
  readonly ceiling: number;
};

const toHit = (row: HitRow): SearchRow => ({
  seq: row.seq,
  threadID: row.thread_id as ThreadID,
  board: row.board_slug as BoardSlug,
  no: row.no as PostNo,
  title: row.title,
  excerpt: row.excerpt,
  score: row.score,
  ceiling: row.ceiling,
});

export const createSearchRepository = (db: DB): SearchRepository => {
  const d1 = db.$client;
  const run = (source: Source, page: SearchPageQuery) => {
    const { sql, binds } = searchSQL(source, page);
    return fromStorage(prepare(d1, sql, binds).all<HitRow>()).map(({ results }) => results.map(toHit));
  };
  return {
    fullText: (match, filter, page) => run(fullTextSource(match, filter), page),
    substring: (match, filter, page) => run(substringSource(match, filter), page),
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
