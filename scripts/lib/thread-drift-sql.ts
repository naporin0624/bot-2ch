// The statements of scripts/thread-drift.ts: SELECT only, every value bound as text. Their tests run them on SQLite with the migrations.

/**
 * ?1 the end, ?2 thread ids, ?3 boards, ?4 boards to leave out (JSON arrays; an empty ?2 or ?3 takes all).
 * Started from another thread: the link that branch_from stores, else a post 1 that names an older thread. NULL when only the start of post 1 is in D1 and names none.
 */
export const THREADS = `
  SELECT t.id, t.created_at, coalesce(t.rules, '[]') AS rules,
    CASE
      WHEN EXISTS (SELECT 1 FROM thread_branches AS branch WHERE branch.thread_id = t.id) THEN 1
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

/** Of the posts p. ?1 the end, ?2 thread ids. */
const LIVE = 'p.deleted_at IS NULL AND p.created_at < CAST(?1 AS INTEGER) AND p.thread_id IN (SELECT value FROM json_each(?2))';

export const POST_COUNT = `SELECT count(*) AS n FROM posts AS p WHERE ${LIVE}`;

const authorOf = (post: string): string => `coalesce('◆' || ${post}.author_trip, ${post}.author_name)`;

/** One row per author. Trips and names stay in D1: an author leaves it as the seq of the first of their posts. */
export const AUTHORS = `SELECT min(p.seq) AS first_seq, count(*) AS posts FROM posts AS p WHERE ${LIVE} GROUP BY ${authorOf('p')}`;

/**
 * The ?5 posts after no ?4 of the thread ?3, thread by thread. ?6 the first_seq of every author, as a JSON array.
 * In the order of the primary key, so a page starts where the last one ended and reads only its own posts.
 */
export const POSTS = `
  WITH authors AS MATERIALIZED (SELECT a.seq, ${authorOf('a')} AS name FROM json_each(?6) AS firsts CROSS JOIN posts AS a ON a.seq = firsts.value)
  SELECT p.thread_id, p.no, p.created_at, p.body_chars AS chars, (SELECT authors.seq FROM authors WHERE authors.name = ${authorOf('p')}) AS author,
    (SELECT group_concat(r.to_no) FROM post_replies AS r WHERE r.thread_id = p.thread_id AND r.from_no = p.no) AS reply_to
  FROM threads AS t CROSS JOIN posts AS p ON p.thread_id = t.id
  WHERE t.id >= ?3 AND p.no > iif(t.id = ?3, CAST(?4 AS INTEGER), 0) AND ${LIVE}
  ORDER BY t.id, p.no LIMIT CAST(?5 AS INTEGER)`;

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
