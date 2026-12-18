import { COMPLETE_LEASE_MS } from '@bot-2ch/domain/attachment-upload';
import type { UploadRejection, UploadSession } from '@bot-2ch/domain/attachment-upload';
import { AttachmentNotFoundError, StorageUnavailableError } from '@bot-2ch/domain/errors';
import type { AttachmentID, EpochMillis, Principal } from '@bot-2ch/domain/model';
import { err, errAsync, ok, okAsync, Result } from 'neverthrow';
import type { ResultAsync } from 'neverthrow';
import { z } from 'zod';
import { insertAttachmentStatement } from './attachments';
import type { DB } from './d1';
import { fromStorage } from './d1';
import type { NewAttachment, UploadRecord, UploadRepository } from './ports';

// attachment_uploads ↔ UploadSession. Each save is an UPDATE guarded by the state it leaves (the claim time
// included), so of two writers racing on one session only one moves it.

const COLUMNS = 'id, r2_key, upload_id, filename, bytes, alt, uploaded_by_principal, created_at, expires_at, claimed_at, verified_at, rejected_at, rejection, expired_at, cleaned_at';
const UNSETTLED = 'verified_at IS NULL AND rejected_at IS NULL AND expired_at IS NULL';

const nullableInt = z.number().int().nullable();

const rowSchema = z.object({
  id: z.string(),
  r2_key: z.string(),
  upload_id: z.string(),
  filename: z.string(),
  bytes: z.number().int(),
  alt: z.string().nullable(),
  uploaded_by_principal: z.string(),
  created_at: z.number().int(),
  expires_at: z.number().int(),
  claimed_at: nullableInt,
  verified_at: nullableInt,
  rejected_at: nullableInt,
  rejection: z.string().nullable(),
  expired_at: nullableInt,
  cleaned_at: nullableInt,
});

type UploadRow = z.infer<typeof rowSchema>;

const rejectionSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('tooLarge'), bytes: z.number().int(), limitBytes: z.number().int() }),
  z.object({
    kind: z.literal('denied'),
    reason: z.enum(['denylisted-extension', 'denylisted-content', 'unsafe-url', 'fetch-failed', 'already-attached', 'size-mismatch', 'upload-incomplete']),
  }),
]);

const parseRejection = (raw: string): Result<UploadRejection, StorageUnavailableError> => {
  const parsed = rejectionSchema.safeParse(Result.fromThrowable(JSON.parse)(raw).unwrapOr(undefined));
  return parsed.success ? ok(parsed.data) : err(new StorageUnavailableError({ cause: new Error('unreadable attachment_uploads.rejection') }));
};

const sessionOf = (row: UploadRow): Result<UploadSession, StorageUnavailableError> => {
  const cleanup = row.cleaned_at === null ? 'requested' : 'done';
  if (row.verified_at !== null) return ok({ kind: 'verified' });
  if (row.rejected_at !== null) return parseRejection(row.rejection ?? '').map((rejection) => ({ kind: 'rejected', rejection, cleanup }));
  if (row.expired_at !== null) return ok({ kind: 'expired', cleanup });
  if (row.claimed_at !== null) return ok({ kind: 'completing', since: row.claimed_at, expiresAt: row.expires_at });
  return ok({ kind: 'issued', expiresAt: row.expires_at });
};

const toRecord = (raw: unknown): Result<UploadRecord, StorageUnavailableError> => {
  const parsed = rowSchema.safeParse(raw);
  if (!parsed.success) return err(new StorageUnavailableError({ cause: parsed.error }));
  const row = parsed.data;
  return sessionOf(row).map((session) => ({
    id: row.id as AttachmentID,
    r2Key: row.r2_key,
    uploadID: row.upload_id,
    filename: row.filename,
    bytes: row.bytes,
    alt: row.alt ?? undefined,
    uploadedBy: row.uploaded_by_principal as Principal,
    session,
  }));
};

type Guarded = { readonly sql: string; readonly params: readonly (string | number)[] };

/** The WHERE clause that pins the row to `from`. */
const guardOf = (from: UploadSession): Guarded | undefined => {
  switch (from.kind) {
    case 'issued':
      return { sql: `claimed_at IS NULL AND ${UNSETTLED}`, params: [] };
    case 'completing':
      return { sql: `claimed_at = ? AND ${UNSETTLED}`, params: [from.since] };
    case 'rejected':
    case 'expired':
      return from.cleanup === 'requested' ? { sql: 'cleaned_at IS NULL AND (rejected_at IS NOT NULL OR expired_at IS NOT NULL)', params: [] } : undefined;
    case 'verified':
      return undefined;
    default: {
      const _exhaustive: never = from;
      return _exhaustive;
    }
  }
};

/** The SET that writes `to`. */
const setOf = (to: UploadSession, now: EpochMillis): Guarded | undefined => {
  switch (to.kind) {
    case 'issued':
      return { sql: 'claimed_at = NULL', params: [] };
    case 'completing':
      return { sql: 'claimed_at = ?', params: [to.since] };
    case 'verified':
      return { sql: 'verified_at = ?', params: [now] };
    case 'rejected':
      return to.cleanup === 'requested' ? { sql: 'rejected_at = ?, rejection = ?', params: [now, JSON.stringify(to.rejection)] } : { sql: 'cleaned_at = ?', params: [now] };
    case 'expired':
      return to.cleanup === 'requested' ? { sql: 'expired_at = ?', params: [now] } : { sql: 'cleaned_at = ?', params: [now] };
    default: {
      const _exhaustive: never = to;
      return _exhaustive;
    }
  }
};

const updateStatement = (d1: D1Database, id: AttachmentID, set: Guarded, guard: Guarded): D1PreparedStatement =>
  d1.prepare(`UPDATE attachment_uploads SET ${set.sql} WHERE id = ? AND ${guard.sql} RETURNING id`).bind(...set.params, id, ...guard.params);

const save = (d1: D1Database, id: AttachmentID, from: UploadSession, to: UploadSession, now: EpochMillis, attachment: NewAttachment | undefined): ResultAsync<boolean, StorageUnavailableError> => {
  const guard = guardOf(from);
  const set = setOf(to, now);
  if (guard === undefined || set === undefined) return okAsync(false);
  const update = updateStatement(d1, id, set, guard);
  if (attachment === undefined || to.kind !== 'verified') return fromStorage(update.all()).map(({ results }) => results.length === 1);
  // The attachments row lands only if this batch's UPDATE took the session.
  const insert = insertAttachmentStatement(d1, attachment, { sql: 'EXISTS (SELECT 1 FROM attachment_uploads WHERE id = ? AND verified_at = ?)', params: [id, now] });
  return fromStorage(d1.batch([update, insert])).map(([updated]) => updated?.results.length === 1);
};

export const createUploadRepository = (db: DB): UploadRepository => {
  const d1 = db.$client;
  const select = (statement: D1PreparedStatement): ResultAsync<readonly UploadRecord[], StorageUnavailableError> =>
    fromStorage(statement.all()).andThen(({ results }) => Result.combine(results.map(toRecord)));
  return {
    insert: (upload) =>
      fromStorage(
        d1
          .prepare('INSERT INTO attachment_uploads (id, r2_key, upload_id, filename, bytes, alt, uploaded_by_principal, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
          .bind(upload.id, upload.r2Key, upload.uploadID, upload.filename, upload.bytes, upload.alt ?? null, upload.uploadedBy, upload.createdAt, upload.expiresAt)
          .run(),
      ).map(() => undefined),
    require: (attachmentID) =>
      select(d1.prepare(`SELECT ${COLUMNS} FROM attachment_uploads WHERE id = ?`).bind(attachmentID)).andThen(([record]) =>
        record === undefined ? errAsync(new AttachmentNotFoundError(attachmentID)) : okAsync(record),
      ),
    save: (attachmentID, from, to, now, attachment) => save(d1, attachmentID, from, to, now, attachment),
    // A claim still inside its lease cannot be swept yet: leaving it out keeps it from filling the batch every run.
    listExpired: (now, limit) =>
      select(
        d1
          .prepare(`SELECT ${COLUMNS} FROM attachment_uploads WHERE ${UNSETTLED} AND expires_at <= ? AND (claimed_at IS NULL OR claimed_at <= ?) ORDER BY expires_at LIMIT ?`)
          .bind(now, now - COMPLETE_LEASE_MS, limit),
      ),
    listCleanupRequested: (limit) =>
      select(
        d1
          .prepare(
            `SELECT ${COLUMNS} FROM attachment_uploads WHERE cleaned_at IS NULL AND (rejected_at IS NOT NULL OR expired_at IS NOT NULL) ORDER BY cleanup_failed_at IS NOT NULL, cleanup_failed_at, created_at LIMIT ?`,
          )
          .bind(limit),
      ),
    cleanupFailed: (attachmentID, now) => fromStorage(d1.prepare('UPDATE attachment_uploads SET cleanup_failed_at = ? WHERE id = ?').bind(now, attachmentID).run()).map(() => undefined),
  };
};
