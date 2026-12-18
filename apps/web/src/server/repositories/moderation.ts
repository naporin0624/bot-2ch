import type { ThreadID } from '@bot-2ch/domain/model';
import type { DB } from './d1';
import { fromStorage } from './d1';
import type { ModerationRepository } from './ports';
import { THREAD_COLUMNS, toThreadRecord } from './rows';
import type { ThreadRow } from './rows';

export const createModerationRepository = (db: DB): ModerationRepository => {
  const d1 = db.$client;
  return {
    isBanned: (principal) => fromStorage(d1.prepare('SELECT 1 AS banned FROM banned_principals WHERE principal = ?').bind(principal).first()).map((row) => row !== null),
    ban: (principal, reason, by, now) =>
      fromStorage(
        d1
          .prepare(
            'INSERT INTO banned_principals (principal, reason, banned_by, created_at) VALUES (?, ?, ?, ?) ON CONFLICT (principal) DO UPDATE SET reason = excluded.reason, banned_by = excluded.banned_by',
          )
          .bind(principal, reason, by, now)
          .run(),
      ).map(() => undefined),
    // The post and its attachments in one batch: attachment-lifecycle `delete` (live → deleted{requested}) is
    // durable before any R2 work, so listObjectRequested retries it if the deferred purge fails.
    deletePost: (threadID, no, reason, now) =>
      fromStorage(
        d1.batch([
          d1.prepare('UPDATE posts SET deleted_at = ?3, deleted_reason = ?4 WHERE thread_id = ?1 AND no = ?2 AND deleted_at IS NULL RETURNING no').bind(threadID, no, now, reason),
          d1
            .prepare(
              `UPDATE attachments SET deleted_at = ?3 WHERE deleted_at IS NULL AND swept_at IS NULL AND changes() = 1
               AND id IN (SELECT attachment_id FROM post_attachments WHERE thread_id = ?1 AND no = ?2)`,
            )
            .bind(threadID, no, now),
        ]),
      ).map(([deleted]) => (deleted?.results.length ?? 0) === 1),
    // As deletePost: the attachments are marked in the same batch, so /files stops serving them before the purge.
    deleteThread: (threadID, reason, now) =>
      fromStorage(
        d1.batch([
          d1.prepare('UPDATE threads SET deleted_at = ?2, deleted_reason = ?3 WHERE id = ?1 AND deleted_at IS NULL RETURNING id').bind(threadID, now, reason),
          d1
            .prepare(
              `UPDATE attachments SET deleted_at = ?2 WHERE deleted_at IS NULL AND swept_at IS NULL AND changes() = 1
               AND id IN (SELECT attachment_id FROM post_attachments WHERE thread_id = ?1)`,
            )
            .bind(threadID, now),
        ]),
      ).map(([deleted]) => (deleted?.results.length ?? 0) === 1),
    deleteBoard: (board, reason, now) =>
      fromStorage(
        d1.batch([
          d1.prepare('UPDATE boards SET deleted_at = ?2, deleted_reason = ?3 WHERE slug = ?1 AND deleted_at IS NULL RETURNING slug').bind(board, now, reason),
          d1.prepare('UPDATE threads SET deleted_at = ?2, deleted_reason = ?3 WHERE board_slug = ?1 AND deleted_at IS NULL AND changes() = 1 RETURNING id').bind(board, now, reason),
          // The threads this batch deleted are the board's threads with deleted_at = now.
          d1
            .prepare(
              `UPDATE attachments SET deleted_at = ?2 WHERE deleted_at IS NULL AND swept_at IS NULL
               AND id IN (SELECT pa.attachment_id FROM post_attachments pa JOIN threads t ON t.id = pa.thread_id WHERE t.board_slug = ?1 AND t.deleted_at = ?2)`,
            )
            .bind(board, now),
        ]),
      ).map(([, threads]) => ((threads?.results ?? []) as readonly { id: string }[]).map((row) => row.id as ThreadID)),
    markPurged: (threadID, now) =>
      fromStorage(d1.prepare('UPDATE threads SET purged_at = ?2 WHERE id = ?1 AND deleted_at IS NOT NULL AND purged_at IS NULL').bind(threadID, now).run()).map(() => undefined),
    listUnpurged: (limit) =>
      fromStorage(d1.prepare(`SELECT ${THREAD_COLUMNS} FROM threads WHERE deleted_at IS NOT NULL AND purged_at IS NULL ORDER BY deleted_at LIMIT ?`).bind(limit).all<ThreadRow>()).map(({ results }) =>
        results.map(toThreadRecord),
      ),
  };
};
