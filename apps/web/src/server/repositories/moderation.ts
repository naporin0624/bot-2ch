import type { BoardSlug, ThreadID } from '@bot-2ch/domain/model';
import type { DB } from './d1';
import { fromStorage } from './d1';
import type { ModerationRepository } from './ports';
import { THREAD_COLUMNS, toThreadRecord } from './rows';
import type { ThreadRow } from './rows';
import { branchedFromSQL } from './thread-branches-sql';

type Method<K extends keyof ModerationRepository> = (d1: D1Database) => ModerationRepository[K];

const isBanned: Method<'isBanned'> = (d1) => (principal) => fromStorage(d1.prepare('SELECT 1 AS banned FROM banned_principals WHERE principal = ?').bind(principal).first()).map((row) => row !== null);

// One batch, so what reaches outside Access ends with the ban: the public links and the push subscriptions they made.
const ban: Method<'ban'> = (d1) => (principal, reason, by, now) =>
  fromStorage(
    d1.batch([
      d1
        .prepare(
          'INSERT INTO banned_principals (principal, reason, banned_by, created_at) VALUES (?, ?, ?, ?) ON CONFLICT (principal) DO UPDATE SET reason = excluded.reason, banned_by = excluded.banned_by',
        )
        .bind(principal, reason, by, now),
      d1.prepare('UPDATE thread_shares SET revoked_at = ?2 WHERE created_by_principal = ?1 AND revoked_at IS NULL').bind(principal, now),
      d1.prepare('DELETE FROM push_subscriptions WHERE principal = ?').bind(principal),
    ]),
  ).map(() => undefined);

// The post and its attachments in one batch: attachment-lifecycle `delete` (live → deleted{requested}) is
// durable before any R2 work, so listObjectRequested retries it if the deferred purge fails.
// The time is no earlier than any digest of the thread: `now` was taken before this commit (specs/thread-digest.qnt).
const deletePost: Method<'deletePost'> = (d1) => (threadID, no, reason, by, now) =>
  fromStorage(
    d1.batch([
      d1
        .prepare(
          `UPDATE posts SET deleted_at = MAX(?3, COALESCE((SELECT MAX(created_at) FROM thread_digests WHERE thread_id = ?1), 0)), deleted_reason = ?4, deleted_by = ?5
               WHERE thread_id = ?1 AND no = ?2 AND deleted_at IS NULL RETURNING no`,
        )
        .bind(threadID, no, now, reason, by),
      d1
        .prepare(
          `UPDATE attachments SET deleted_at = ?3 WHERE deleted_at IS NULL AND swept_at IS NULL AND changes() = 1
               AND id IN (SELECT attachment_id FROM post_attachments WHERE thread_id = ?1 AND no = ?2)`,
        )
        .bind(threadID, no, now),
    ]),
  ).map(([deleted]) => (deleted?.results.length ?? 0) === 1);

// As deletePost: the attachments are marked in the same batch, so /files stops serving them before the purge.
const deleteThread: Method<'deleteThread'> = (d1) => (threadID, reason, by, now) =>
  fromStorage(
    d1.batch<{ board_slug: string }>([
      d1.prepare('UPDATE threads SET deleted_at = ?2, deleted_reason = ?3, deleted_by = ?4 WHERE id = ?1 AND deleted_at IS NULL RETURNING board_slug').bind(threadID, now, reason, by),
      d1
        .prepare(
          `UPDATE attachments SET deleted_at = ?2 WHERE deleted_at IS NULL AND swept_at IS NULL AND changes() = 1
               AND id IN (SELECT attachment_id FROM post_attachments WHERE thread_id = ?1)`,
        )
        .bind(threadID, now),
    ]),
  ).map(([deleted]) => (deleted?.results[0]?.board_slug as BoardSlug | undefined) ?? null);

const deleteBoard: Method<'deleteBoard'> = (d1) => (board, reason, by, now) =>
  fromStorage(
    d1.batch([
      d1.prepare('UPDATE boards SET deleted_at = ?2, deleted_reason = ?3, deleted_by = ?4 WHERE slug = ?1 AND deleted_at IS NULL RETURNING slug').bind(board, now, reason, by),
      d1.prepare('UPDATE threads SET deleted_at = ?2, deleted_reason = ?3, deleted_by = ?4 WHERE board_slug = ?1 AND deleted_at IS NULL AND changes() = 1 RETURNING id').bind(board, now, reason, by),
      // The threads this batch deleted are the board's threads with deleted_at = now.
      d1
        .prepare(
          `UPDATE attachments SET deleted_at = ?2 WHERE deleted_at IS NULL AND swept_at IS NULL
               AND id IN (SELECT pa.attachment_id FROM post_attachments pa JOIN threads t ON t.id = pa.thread_id WHERE t.board_slug = ?1 AND t.deleted_at = ?2)`,
        )
        .bind(board, now),
    ]),
  ).map(([, threads]) => ((threads?.results ?? []) as readonly { id: string }[]).map((row) => row.id as ThreadID));

// The destination is checked inside the UPDATE, so a concurrent delete_board cannot leave a live thread on a deleted board.
// The boards are recomputed with the formula of migration 0005.
const moveThread: Method<'moveThread'> = (d1) => (move, by, now) =>
  fromStorage(
    d1.batch<{ id: number }>([
      d1
        .prepare('UPDATE threads SET board_slug = ?3 WHERE id = ?1 AND board_slug = ?2 AND ?2 <> ?3 AND deleted_at IS NULL AND EXISTS (SELECT 1 FROM boards WHERE slug = ?3 AND deleted_at IS NULL)')
        .bind(move.threadID, move.from, move.to),
      d1
        .prepare('INSERT INTO thread_moves (thread_id, from_board, to_board, reason, moved_by, moved_at) SELECT ?1, ?2, ?3, ?4, ?5, ?6 WHERE changes() = 1 RETURNING id')
        .bind(move.threadID, move.from, move.to, move.reason, by, now),
      d1
        .prepare(
          'UPDATE boards SET last_posted_at = MAX(created_at, COALESCE((SELECT MAX(last_posted_at) FROM threads WHERE threads.board_slug = boards.slug), 0)) WHERE slug IN (?1, ?2) AND changes() = 1',
        )
        .bind(move.from, move.to),
    ]),
  ).map(([, recorded]) => recorded?.results[0]?.id ?? null);

const markPurged: Method<'markPurged'> = (d1) => (threadID, now) =>
  fromStorage(d1.prepare('UPDATE threads SET purged_at = ?2 WHERE id = ?1 AND deleted_at IS NOT NULL AND purged_at IS NULL').bind(threadID, now).run()).map(() => undefined);

const listUnpurged: Method<'listUnpurged'> = (d1) => (limit) =>
  fromStorage(
    d1
      .prepare(`SELECT ${THREAD_COLUMNS}, ${branchedFromSQL('threads.id')} AS branched_from FROM threads WHERE deleted_at IS NOT NULL AND purged_at IS NULL ORDER BY deleted_at LIMIT ?`)
      .bind(limit)
      .all<ThreadRow>(),
  ).map(({ results }) => results.map(toThreadRecord));

export const createModerationRepository = (db: DB): ModerationRepository => {
  const d1 = db.$client;
  return {
    isBanned: isBanned(d1),
    ban: ban(d1),
    deletePost: deletePost(d1),
    deleteThread: deleteThread(d1),
    deleteBoard: deleteBoard(d1),
    markPurged: markPurged(d1),
    listUnpurged: listUnpurged(d1),
    moveThread: moveThread(d1),
  };
};
