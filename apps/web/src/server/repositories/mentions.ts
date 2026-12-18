import type { Author, BoardSlug, PostNo, ThreadID, Trip } from '@bot-2ch/domain/model';
import type { DB } from './d1';
import { fromStorage } from './d1';
import type { MentionRepository, MentionRow } from './ports';

type Row = {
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

const toMention = (row: Row): MentionRow => {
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

export const createMentionRepository = (db: DB): MentionRepository => {
  const d1 = db.$client;
  return {
    // The primary key (trip, seq) serves the range; deleted posts, threads and boards drop out in the join.
    page: (trip, bounds, limit) =>
      fromStorage(
        d1
          .prepare(
            `SELECT m.seq, m.thread_id, t.board_slug, t.title, m.no, p.author_name, p.author_trip, p.excerpt, p.created_at
             FROM post_mentions m JOIN posts p ON p.thread_id = m.thread_id AND p.no = m.no
               JOIN threads t ON t.id = m.thread_id JOIN boards b ON b.slug = t.board_slug
             WHERE m.trip = ?1 AND m.seq > ?2 AND (?3 IS NULL OR m.seq < ?3)
               AND p.deleted_at IS NULL AND t.deleted_at IS NULL AND b.deleted_at IS NULL
             ORDER BY m.seq DESC LIMIT ?4`,
          )
          .bind(trip, bounds.floor, bounds.before, limit)
          .all<Row>(),
      ).map(({ results }) => results.map(toMention)),
  };
};
