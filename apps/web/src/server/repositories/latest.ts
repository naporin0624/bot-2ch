import type { Author, BoardSlug, PostNo, ThreadID, Trip } from '@bot-2ch/domain/model';
import type { DB } from './d1';
import { fromStorage } from './d1';
import type { LatestFilter, LatestRepository, PostSummaryRow, LatestTextMatch } from './ports';

export type PostSummaryDBRow = {
  readonly seq: number;
  readonly thread_id: string;
  readonly board_slug: string;
  readonly title: string;
  readonly no: number;
  readonly author_name: string;
  readonly author_trip: string | null;
  readonly excerpt: string;
  readonly created_at: number;
};

export const toPostSummary = (row: PostSummaryDBRow): PostSummaryRow => {
  const author: Author = { name: row.author_name, trip: row.author_trip as Trip | null };
  return {
    seq: row.seq,
    threadID: row.thread_id as ThreadID,
    board: row.board_slug as BoardSlug,
    title: row.title,
    no: row.no as PostNo,
    author,
    excerpt: row.excerpt,
    createdAt: row.created_at,
  };
};

const COLUMNS = 'p.seq, p.thread_id, t.board_slug, t.title, p.no, p.author_name, p.author_trip, p.excerpt, p.created_at';
const LIVE = 'p.deleted_at IS NULL AND t.deleted_at IS NULL AND b.deleted_at IS NULL';
const JOINS = 'JOIN threads t ON t.id = p.thread_id JOIN boards b ON b.slug = t.board_slug';

/** ?1 board, ?2 before (seq), ?3 limit, ?4 / ?5 the text match, ?6 trip. */
const sqlFor = (text: LatestTextMatch | undefined): string => {
  const where = `(?1 IS NULL OR t.board_slug = ?1) AND (?2 IS NULL OR p.seq < ?2) AND (?6 IS NULL OR p.author_trip = ?6) AND ${LIVE}`;
  switch (text?.kind) {
    case undefined:
      return `SELECT ${COLUMNS} FROM posts p ${JOINS} WHERE ${where} ORDER BY p.seq DESC LIMIT ?3`;
    case 'fullText':
      return `SELECT ${COLUMNS} FROM posts_fts f JOIN posts p ON p.seq = f.rowid ${JOINS} WHERE posts_fts MATCH ?4 AND ${where} ORDER BY p.seq DESC LIMIT ?3`;
    case 'substring':
      return `SELECT ${COLUMNS} FROM posts p ${JOINS} WHERE p.excerpt LIKE ?4 ESCAPE '\\' AND p.created_at >= ?5 AND ${where} ORDER BY p.seq DESC LIMIT ?3`;
    default: {
      const _exhaustive: never = text;
      return _exhaustive;
    }
  }
};

/** ?4 and ?5, unused ones bound as NULL so ?6 keeps its place. */
const textParams = (text: LatestTextMatch | undefined): readonly (string | number | null)[] => {
  switch (text?.kind) {
    case undefined:
      return [null, null];
    case 'fullText':
      return [text.phrase, null];
    case 'substring':
      return [text.pattern, text.since];
    default: {
      const _exhaustive: never = text;
      return _exhaustive;
    }
  }
};

export const createLatestRepository = (db: DB): LatestRepository => {
  const d1 = db.$client;
  return {
    latest: (filter: LatestFilter, before, limit) =>
      fromStorage(
        d1
          .prepare(sqlFor(filter.text))
          .bind(filter.board ?? null, before ?? null, limit, ...textParams(filter.text), filter.trip ?? null)
          .all<PostSummaryDBRow>(),
      ).map(({ results }) => results.map(toPostSummary)),
  };
};
