// The statements of scripts/thread-drift.ts: SELECT only, every value bound as text. Their tests run them on SQLite with the migrations.

/**
 * ?1 the end, ?2 thread ids, ?3 boards, ?4 boards to leave out (JSON arrays; an empty ?2 or ?3 takes all).
 * A post 1 that names an older thread is taken as started from it; there is no stored link. NULL when only the start of it is in D1 and names none.
 */
export const THREADS = `
  SELECT t.id, t.created_at, coalesce(t.rules, '[]') AS rules,
    CASE
      WHEN EXISTS (
        SELECT 1 FROM posts AS opening JOIN threads AS older ON older.created_at < t.created_at
        WHERE opening.thread_id = t.id AND opening.no = 1 AND opening.deleted_at IS NULL
          AND instr(coalesce(opening.body_inline, opening.search_text, opening.excerpt), older.id) > 0
      ) THEN 1
      WHEN EXISTS (SELECT 1 FROM posts AS opening WHERE opening.thread_id = t.id AND opening.no = 1 AND opening.deleted_at IS NULL AND opening.body_inline IS NULL) THEN NULL
      ELSE 0
    END AS from_another
  FROM threads AS t JOIN boards AS b ON b.slug = t.board_slug
  WHERE t.deleted_at IS NULL AND b.deleted_at IS NULL AND t.created_at < CAST(?1 AS INTEGER)
    AND (json_array_length(?2) = 0 OR t.id IN (SELECT value FROM json_each(?2)))
    AND (json_array_length(?3) = 0 OR t.board_slug IN (SELECT value FROM json_each(?3)))
    AND t.board_slug NOT IN (SELECT value FROM json_each(?4))`;

/** ?1 the end, ?2 thread ids. */
const LIVE_POSTS = `FROM posts WHERE deleted_at IS NULL AND created_at < CAST(?1 AS INTEGER) AND thread_id IN (SELECT value FROM json_each(?2))`;

export const POST_COUNT = `SELECT count(*) AS n ${LIVE_POSTS}`;

/** A page of ?4 posts after seq ?3. Trips and names stay in D1: an author leaves it as a rank. */
export const POSTS = `
  WITH live AS (SELECT thread_id, no, seq, created_at, body_chars AS chars, dense_rank() OVER (ORDER BY coalesce('◆' || author_trip, author_name)) AS author ${LIVE_POSTS})
  SELECT *, (SELECT group_concat(r.to_no) FROM post_replies AS r WHERE r.thread_id = live.thread_id AND r.from_no = live.no) AS reply_to
  FROM live WHERE seq > CAST(?3 AS INTEGER) ORDER BY seq LIMIT CAST(?4 AS INTEGER)`;

/** ?1 the picked posts, as a JSON array of [thread id, no]. */
export const SAMPLED = `
  SELECT p.thread_id, p.no, t.title, p.created_at, coalesce(p.body_inline, p.search_text, p.excerpt) AS body, p.body_inline IS NULL AS is_cut,
    (SELECT coalesce(o.body_inline, o.search_text, o.excerpt) FROM posts AS o WHERE o.thread_id = p.thread_id AND o.no = 1 AND o.deleted_at IS NULL) AS opening,
    (SELECT json_group_array(json_object('no', a.no, 'body', coalesce(a.body_inline, a.search_text, a.excerpt), 'is_cut', a.body_inline IS NULL))
      FROM post_replies AS r JOIN posts AS a ON a.thread_id = r.thread_id AND a.no = r.to_no
      WHERE r.thread_id = p.thread_id AND r.from_no = p.no AND a.deleted_at IS NULL) AS answered
  FROM json_each(?1) AS picked JOIN threads AS t ON t.id = json_extract(picked.value, '$[0]')
    JOIN posts AS p ON p.thread_id = t.id AND p.no = json_extract(picked.value, '$[1]')
  WHERE p.deleted_at IS NULL`;
