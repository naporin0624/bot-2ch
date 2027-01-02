import type { BoardSlug, PostNo, ThreadID, Trip } from '@bot-2ch/domain/model';
import type { PostEmbedding } from '@bot-2ch/domain/post-embedding';
import { okAsync } from 'neverthrow';
import type { DB } from './d1';
import { fromStorage } from './d1';
import type { EmbeddableRow, EmbeddingMark, EmbeddingRepository, EmbeddingRow } from './ports';
import { INDEXED_TEXT } from './full-text-sql';

type StateRow = { readonly thread_id: string; readonly no: number; readonly embed_attempts: number; readonly embed_after: number };
type PendingRow = StateRow & {
  readonly board_slug: string;
  readonly title: string;
  readonly author_trip: string | null;
  readonly created_at: number;
  readonly text: string;
  readonly body_key: string | null;
};

const STATE_COLUMNS = 'p.thread_id, p.no, p.embed_attempts, p.embed_after';
/** A body in R2 has only its excerpt indexed, unless a ui fence gave it a search text of its own (an archived one has none). */
const PENDING_COLUMNS = `${STATE_COLUMNS}, t.board_slug, t.title, p.author_trip, p.created_at, ${INDEXED_TEXT} AS text, CASE WHEN p.search_text IS NULL THEN p.body_r2_key END AS body_key`;

const FIND_PENDING_SQL = `SELECT ${PENDING_COLUMNS} FROM posts p JOIN threads t ON t.id = p.thread_id WHERE p.thread_id = ? AND p.no = ? AND p.embed_state = 'pending' AND p.embed_after <= ?`;

export const LIST_PENDING_SQL = `SELECT ${PENDING_COLUMNS} FROM posts p INDEXED BY posts_embed_pending_idx CROSS JOIN threads t ON t.id = p.thread_id
  WHERE p.embed_state = 'pending' AND p.embed_after <= ? ORDER BY p.embed_attempts, p.seq DESC LIMIT ?`;

export const LIST_REMOVING_SQL = `SELECT ${STATE_COLUMNS} FROM posts p INDEXED BY posts_embed_removing_idx WHERE p.embed_state = 'removing' AND p.embed_after <= ? ORDER BY p.seq LIMIT ?`;

/** One item: thread, no, the state, attempts and embed_after that were read, then the three to write. */
export const MARK_SQL = `UPDATE posts SET embed_state = j.value ->> 5, embed_attempts = j.value ->> 6, embed_after = j.value ->> 7
  FROM json_each(?) j
  WHERE posts.thread_id = j.value ->> 0 AND posts.no = j.value ->> 1 AND posts.embed_state = j.value ->> 2 AND posts.embed_attempts = j.value ->> 3 AND posts.embed_after = j.value ->> 4`;

const attemptsOf = (embedding: PostEmbedding): number => (embedding.kind === 'pending' ? embedding.attempts : 0);

const toRow = (row: StateRow, embedding: PostEmbedding): EmbeddingRow => ({ threadID: row.thread_id as ThreadID, no: row.no as PostNo, embedding, after: row.embed_after });

const toEmbeddable = (row: PendingRow): EmbeddableRow => ({
  ...toRow(row, { kind: 'pending', attempts: row.embed_attempts }),
  board: row.board_slug as BoardSlug,
  title: row.title,
  trip: row.author_trip as Trip | null,
  createdAt: row.created_at,
  source: row.body_key === null ? { kind: 'text', text: row.text } : { kind: 'r2', key: row.body_key },
});

const markItem = ({ row, next, after }: EmbeddingMark) => [row.threadID, row.no, row.embedding.kind, attemptsOf(row.embedding), row.after, next.kind, attemptsOf(next), after];

export const createEmbeddingRepository = (db: DB): EmbeddingRepository => {
  const d1 = db.$client;
  return {
    findPending: ({ threadID, no }, now) => fromStorage(d1.prepare(FIND_PENDING_SQL).bind(threadID, no, now).first<PendingRow>()).map((row) => (row === null ? undefined : toEmbeddable(row))),
    listPending: (now, limit) => fromStorage(d1.prepare(LIST_PENDING_SQL).bind(now, limit).all<PendingRow>()).map(({ results }) => results.map(toEmbeddable)),
    listRemoving: (now, limit) => fromStorage(d1.prepare(LIST_REMOVING_SQL).bind(now, limit).all<StateRow>()).map(({ results }) => results.map((row) => toRow(row, { kind: 'removing' }))),
    mark: (marks) =>
      marks.length === 0
        ? okAsync(undefined)
        : fromStorage(
            d1
              .prepare(MARK_SQL)
              .bind(JSON.stringify(marks.map(markItem)))
              .run(),
          ).map(() => undefined),
  };
};
