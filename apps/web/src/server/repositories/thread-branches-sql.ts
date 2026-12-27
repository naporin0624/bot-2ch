import type { PostNo, ThreadID } from '@bot-2ch/domain/model';
import type { PostKey } from '@bot-2ch/domain/question';
import { MAX_READ_BRANCHES } from '@bot-2ch/domain/thread-branch';
import { LIVE, postOf } from './questions-sql';
import { fragment } from './sql';
import type { Fragment } from './sql';

// Threads that left a post of another thread (specs/thread-branch.qnt). A side is read only while the other one is live.

/**
 * Follows the first post of a new thread in its batch. A source that is not live gives a NULL source_no, which fails
 * NOT NULL and rolls back everything; one of a full or an archived thread is live.
 */
export const insertBranchSQL = (threadID: ThreadID, source: PostKey): Fragment =>
  fragment(
    `INSERT INTO thread_branches (thread_id, source_thread_id, source_no)
  SELECT ?1, ?2, (SELECT p.no FROM (SELECT 1) one ${postOf('?2', '?3')} WHERE ${LIVE}) WHERE changes() = 1`,
    threadID,
    source.threadID,
    source.no,
  );

/** The live post that a thread left, as JSON `[thread_id, no, board, title]`; `threadID` must not name l, p, t or b. */
export const branchedFromSQL = (threadID: string): string =>
  `(SELECT json_array(p.thread_id, p.no, t.board_slug, t.title) FROM thread_branches l ${postOf('l.source_thread_id', 'l.source_no')} WHERE l.thread_id = ${threadID} AND ${LIVE})`;

/**
 * For each given post of a thread, the live ones of the newest threads that left it, as JSON `[thread_id, board, title]`.
 * Few threads are ever left, so the posts are walked only in one that was.
 */
export const branchesSQL = (threadID: ThreadID, nos: readonly PostNo[]): Fragment =>
  fragment(
    `SELECT k.value AS no, (SELECT json_group_array(json_array(t.id, t.board_slug, t.title))
    FROM (SELECT l.thread_id FROM thread_branches l WHERE l.source_thread_id = ?1 AND l.source_no = k.value ORDER BY l.thread_id DESC LIMIT ${MAX_READ_BRANCHES}) l
      CROSS JOIN threads t ON t.id = l.thread_id CROSS JOIN boards b ON b.slug = t.board_slug
    WHERE t.deleted_at IS NULL AND b.deleted_at IS NULL) AS branches
  FROM json_each(CASE WHEN EXISTS (SELECT 1 FROM thread_branches WHERE source_thread_id = ?1) THEN ?2 ELSE '[]' END) k`,
    threadID,
    JSON.stringify(nos),
  );
