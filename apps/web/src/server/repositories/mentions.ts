import type { DB } from './d1';
import { fromStorage } from './d1';
import { toPostSummary } from './latest';
import type { PostSummaryDBRow } from './latest';
import type { MentionRepository } from './ports';

/** ?1 trip, ?2 floor, ?3 before (NULL: no upper bound), ?4 limit. The primary key (trip, seq) serves both ends of the range. */
export const MENTIONS_SQL = `SELECT m.seq, m.thread_id, t.board_slug, t.title, m.no, p.author_name, p.author_trip, p.excerpt, p.created_at
  FROM post_mentions m JOIN posts p ON p.thread_id = m.thread_id AND p.no = m.no
    JOIN threads t ON t.id = m.thread_id JOIN boards b ON b.slug = t.board_slug
  WHERE m.trip = ?1 AND m.seq > ?2 AND m.seq < COALESCE(?3, 9007199254740991)
    AND p.deleted_at IS NULL AND t.deleted_at IS NULL AND b.deleted_at IS NULL
  ORDER BY m.seq DESC LIMIT ?4`;

export const createMentionRepository = (db: DB): MentionRepository => {
  const d1 = db.$client;
  return {
    page: (trip, bounds, limit) => fromStorage(d1.prepare(MENTIONS_SQL).bind(trip, bounds.floor, bounds.before, limit).all<PostSummaryDBRow>()).map(({ results }) => results.map(toPostSummary)),
  };
};
