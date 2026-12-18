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
    deletePost: (threadID, no, reason, now) =>
      fromStorage(d1.prepare('UPDATE posts SET deleted_at = ?3, deleted_reason = ?4 WHERE thread_id = ?1 AND no = ?2 AND deleted_at IS NULL RETURNING no').bind(threadID, no, now, reason).all()).map(
        ({ results }) => results.length === 1,
      ),
    deleteThread: (threadID, reason, now) =>
      fromStorage(d1.prepare('UPDATE threads SET deleted_at = ?2, deleted_reason = ?3 WHERE id = ?1 AND deleted_at IS NULL RETURNING id').bind(threadID, now, reason).all()).map(
        ({ results }) => results.length === 1,
      ),
    deleteBoard: (board, reason, now) =>
      fromStorage(
        d1.batch([
          d1.prepare('UPDATE boards SET deleted_at = ?2, deleted_reason = ?3 WHERE slug = ?1 AND deleted_at IS NULL RETURNING slug').bind(board, now, reason),
          d1.prepare('UPDATE threads SET deleted_at = ?2, deleted_reason = ?3 WHERE board_slug = ?1 AND deleted_at IS NULL AND changes() = 1 RETURNING id').bind(board, now, reason),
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
