import { AttachmentNotFoundError } from '@bot-2ch/domain/errors';
import type { AttachmentLifecycle } from '@bot-2ch/domain/attachment-lifecycle';
import { ATTACHMENT_TTL_MS } from '@bot-2ch/domain/limits';
import type { AttachmentID, EpochMillis } from '@bot-2ch/domain/model';
import { errAsync, okAsync, Result } from 'neverthrow';
import type { ResultAsync } from 'neverthrow';
import type { StorageUnavailableError } from '@bot-2ch/domain/errors';
import { storedKindOf } from '@bot-2ch/domain/stored-kind';
import type { DB } from './d1';
import { fromStorage } from './d1';
import type { AttachmentRecord, AttachmentRepository, NewAttachment } from './ports';
import { ATTACHMENT_COLUMNS, attachmentColumnsOf, toAttachmentRecord } from './rows';

const LIVE = 'swept_at IS NULL AND deleted_at IS NULL';

/** The UPDATE that moves a row into `lifecycle`, guarded by the state it must still be in. */
const saveStatement = (d1: D1Database, id: AttachmentID, lifecycle: AttachmentLifecycle, now: EpochMillis): D1PreparedStatement | undefined => {
  switch (lifecycle.kind) {
    case 'pending':
    case 'attached':
      // Uploads and attaching are written by insert and the numbering batch, never through save.
      return undefined;
    case 'swept':
      return lifecycle.object === 'requested'
        ? d1.prepare(`UPDATE attachments SET swept_at = ?2 WHERE id = ?1 AND attached_at IS NULL AND ${LIVE} RETURNING id`).bind(id, now)
        : d1.prepare('UPDATE attachments SET object_deleted_at = ?2 WHERE id = ?1 AND swept_at IS NOT NULL AND object_deleted_at IS NULL RETURNING id').bind(id, now);
    case 'deleted':
      return lifecycle.object === 'requested'
        ? d1.prepare(`UPDATE attachments SET deleted_at = ?2 WHERE id = ?1 AND ${LIVE} RETURNING id`).bind(id, lifecycle.deletedAt)
        : d1.prepare('UPDATE attachments SET object_deleted_at = ?2 WHERE id = ?1 AND deleted_at IS NOT NULL AND object_deleted_at IS NULL RETURNING id').bind(id, now);
    default: {
      const _exhaustive: never = lifecycle;
      return _exhaustive;
    }
  }
};

const ATTACHMENT_INSERT_COLUMNS = 'id, kind, r2_key, filename, mime, bytes, sha256, width, height, alt, uploaded_by_principal, created_at';

const attachmentValues = ({ attachment, r2Key, uploadedBy }: NewAttachment): readonly (string | number | null)[] => {
  const sized = attachment.kind === 'file' ? undefined : attachment;
  return [
    attachment.id,
    storedKindOf(attachment.kind),
    r2Key,
    attachment.filename,
    attachment.mime,
    attachment.bytes,
    attachment.sha256,
    sized?.width ?? null,
    sized?.height ?? null,
    attachment.kind === 'image' ? attachment.alt : null,
    uploadedBy,
    attachment.createdAt,
  ];
};

/** INSERT of a new attachments row; with `onlyIf`, a SELECT … WHERE that inserts nothing when the condition fails. */
export const insertAttachmentStatement = (d1: D1Database, row: NewAttachment, onlyIf?: { readonly sql: string; readonly params: readonly (string | number)[] }): D1PreparedStatement => {
  const values = attachmentValues(row);
  if (onlyIf === undefined) return d1.prepare(`INSERT INTO attachments (${ATTACHMENT_INSERT_COLUMNS}) VALUES (${values.map(() => '?').join(', ')})`).bind(...values);
  return d1.prepare(`INSERT INTO attachments (${ATTACHMENT_INSERT_COLUMNS}) SELECT ${values.map(() => '?').join(', ')} WHERE ${onlyIf.sql}`).bind(...values, ...onlyIf.params);
};

const insertAttachment = (d1: D1Database, row: NewAttachment): ResultAsync<void, StorageUnavailableError> => fromStorage(insertAttachmentStatement(d1, row).run()).map(() => undefined);

export const createAttachmentRepository = (db: DB): AttachmentRepository => {
  const d1 = db.$client;
  const select = (statement: D1PreparedStatement): ResultAsync<readonly AttachmentRecord[], StorageUnavailableError> =>
    fromStorage(statement.all()).andThen(({ results }) => Result.combine(results.map(toAttachmentRecord)));

  return {
    insert: (attachment) => insertAttachment(d1, attachment),
    require: (attachmentID) =>
      select(d1.prepare(`SELECT ${ATTACHMENT_COLUMNS} FROM attachments WHERE id = ?`).bind(attachmentID)).andThen(([record]) =>
        record === undefined ? errAsync(new AttachmentNotFoundError(attachmentID)) : okAsync(record),
      ),
    lookup: (ids) => select(d1.prepare(`SELECT ${ATTACHMENT_COLUMNS} FROM attachments WHERE id IN (SELECT value FROM json_each(?))`).bind(JSON.stringify(ids))),
    ofPost: (threadID, no) =>
      select(
        d1.prepare(`SELECT ${attachmentColumnsOf('a')} FROM post_attachments pa JOIN attachments a ON a.id = pa.attachment_id WHERE pa.thread_id = ? AND pa.no = ? ORDER BY pa.idx`).bind(threadID, no),
      ),
    ofThread: (threadID) =>
      select(d1.prepare(`SELECT ${attachmentColumnsOf('a')} FROM post_attachments pa JOIN attachments a ON a.id = pa.attachment_id WHERE pa.thread_id = ? ORDER BY pa.no, pa.idx`).bind(threadID)),
    save: (attachmentID, lifecycle, now) => {
      const statement = saveStatement(d1, attachmentID, lifecycle, now);
      if (statement === undefined) return okAsync(false);
      return fromStorage(statement.all()).map(({ results }) => results.length === 1);
    },
    listExpired: (now, limit) =>
      select(d1.prepare(`SELECT ${ATTACHMENT_COLUMNS} FROM attachments WHERE attached_at IS NULL AND ${LIVE} AND created_at <= ? ORDER BY created_at LIMIT ?`).bind(now - ATTACHMENT_TTL_MS, limit)),
    listObjectRequested: (limit) =>
      select(d1.prepare(`SELECT ${ATTACHMENT_COLUMNS} FROM attachments WHERE object_deleted_at IS NULL AND (swept_at IS NOT NULL OR deleted_at IS NOT NULL) ORDER BY created_at LIMIT ?`).bind(limit)),
  };
};
