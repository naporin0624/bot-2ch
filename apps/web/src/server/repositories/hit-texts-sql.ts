import { INDEXED_TEXT } from './full-text-sql';
import type { PostPlace } from './ports';
import { fragment } from './sql';
import type { Fragment } from './sql';

/** One row per hit still live. CROSS JOIN keeps every lookup on a primary key. */
const HIT_TEXTS = `SELECT k.key AS hit, p.author_name, p.author_trip, p.created_at, ${INDEXED_TEXT} AS text
  FROM json_each(?) k CROSS JOIN posts p ON p.thread_id = k.value ->> 0 AND p.no = k.value ->> 1
    CROSS JOIN threads t ON t.id = p.thread_id CROSS JOIN boards b ON b.slug = t.board_slug
  WHERE p.deleted_at IS NULL AND t.deleted_at IS NULL AND b.deleted_at IS NULL
  ORDER BY k.key`;

export const hitTextsSQL = (hits: readonly PostPlace[]): Fragment => fragment(HIT_TEXTS, JSON.stringify(hits.map(({ threadID, no }) => [threadID, no])));
