import type { AttachmentLifecycle } from '@bot-2ch/domain/attachment-lifecycle';
import { ATTACHMENT_TTL_MS, MAX_POSTS_PER_THREAD } from '@bot-2ch/domain/limits';
import { kindOfStored } from '@bot-2ch/domain/stored-kind';
import type { Attachment, AttachmentID, AttachmentState, BoardSlug, EpochMillis, Principal, Thread, ThreadID, ThreadState } from '@bot-2ch/domain/model';
import { readStoredRules } from '@bot-2ch/domain/thread-rules/rules';
import { StorageUnavailableError } from '@bot-2ch/domain/errors';
import { err, ok } from 'neverthrow';
import type { Result } from 'neverthrow';
import { z } from 'zod';
import type { AttachmentRecord, ThreadRecord } from './ports';
import { branchedFromIn } from './thread-branches';

// D1 rows → domain values. Columns whose values the types cannot promise (kind, the lifecycle marks) are parsed.

export type ThreadRow = {
  readonly id: string;
  readonly board_slug: string;
  readonly title: string;
  readonly created_at: number;
  readonly last_posted_at: number;
  readonly post_count: number;
  readonly is_archived: number;
  readonly deleted_at: number | null;
  readonly purged_at: number | null;
  /** Not read for a list of threads: only a thread by itself shows its rules. */
  readonly rules?: string | null;
  /** The column of branchedFromSQL: read with a thread by itself and with one to purge, not for a list. */
  readonly branched_from?: string | null;
};

export const THREAD_COLUMNS = 'id, board_slug, title, created_at, last_posted_at, post_count, is_archived, deleted_at, purged_at, rules';

/** Of a thread aliased t, for a list: without its rules. */
export const THREAD_LIST_COLUMNS = THREAD_COLUMNS.split(', ')
  .filter((name) => name !== 'rules')
  .map((name) => `t.${name}`)
  .join(', ');

const threadState = (row: ThreadRow): ThreadState => {
  if (row.deleted_at !== null) return { kind: 'deleted', deletedAt: row.deleted_at };
  if (row.is_archived !== 0) return { kind: 'archived' };
  return row.post_count >= MAX_POSTS_PER_THREAD ? { kind: 'full' } : { kind: 'open' };
};

const threadRules = ({ rules }: ThreadRow): Pick<Thread, 'rules'> => {
  const read = rules === null || rules === undefined ? [] : readStoredRules(rules);
  return read.length === 0 ? {} : { rules: read };
};

export const toThread = (row: ThreadRow): Thread => ({
  id: row.id as ThreadID,
  board: row.board_slug as BoardSlug,
  title: row.title,
  createdAt: row.created_at,
  lastPostedAt: row.last_posted_at,
  postCount: row.post_count,
  state: threadState(row),
  ...threadRules(row),
  ...branchedFromIn(row.branched_from),
});

export const toThreadRecord = (row: ThreadRow): ThreadRecord => ({ thread: toThread(row), purge: row.purged_at === null ? 'requested' : 'done' });

const nullableInt = z.number().int().nullable();

export const attachmentRowSchema = z.object({
  id: z.string(),
  kind: z.enum(['image', 'file']),
  r2_key: z.string(),
  filename: z.string(),
  mime: z.string(),
  bytes: z.number().int(),
  sha256: z.string(),
  width: nullableInt,
  height: nullableInt,
  alt: z.string().nullable(),
  uploaded_by_principal: z.string(),
  created_at: z.number().int(),
  attached_at: nullableInt,
  swept_at: nullableInt,
  deleted_at: nullableInt,
  object_deleted_at: nullableInt,
  retain_until: nullableInt,
  retired_at: nullableInt,
  masked: z.number().int(),
});

export type AttachmentRow = z.infer<typeof attachmentRowSchema>;

export const ATTACHMENT_COLUMNS =
  'id, kind, r2_key, filename, mime, bytes, sha256, width, height, alt, uploaded_by_principal, created_at, attached_at, swept_at, deleted_at, object_deleted_at, retain_until, retired_at, masked';

/** The same list qualified with a table alias. */
export const attachmentColumnsOf = (alias: string): string =>
  ATTACHMENT_COLUMNS.split(', ')
    .map((column) => `${alias}.${column}`)
    .join(', ');

const objectMark = (row: AttachmentRow) => (row.object_deleted_at === null ? ('requested' as const) : ('done' as const));

export const toLifecycle = (row: AttachmentRow, ttlMs: number = ATTACHMENT_TTL_MS): AttachmentLifecycle => {
  if (row.deleted_at !== null) return { kind: 'deleted', deletedAt: row.deleted_at, object: objectMark(row) };
  if (row.swept_at !== null) return { kind: 'swept', object: objectMark(row) };
  if (row.retired_at !== null) return { kind: 'retired', retiredAt: row.retired_at, object: objectMark(row) };
  if (row.attached_at !== null) return { kind: 'attached', attachedAt: row.attached_at, retainUntil: row.retain_until };
  return { kind: 'pending', expiresAt: row.created_at + ttlMs, uploadedBy: row.uploaded_by_principal as Principal, retainUntil: row.retain_until };
};

/** What a post shows: a retired file keeps its metadata as `gone`; a swept or deleted one is not shown. */
const shownState = (lifecycle: AttachmentLifecycle): AttachmentState | undefined => {
  switch (lifecycle.kind) {
    case 'pending':
      return { kind: 'pending', expiresAt: lifecycle.expiresAt };
    case 'attached':
      return { kind: 'attached', attachedAt: lifecycle.attachedAt };
    case 'retired':
      return { kind: 'gone', goneAt: lifecycle.retiredAt };
    case 'swept':
    case 'deleted':
      return undefined;
    default: {
      const _exhaustive: never = lifecycle;
      return _exhaustive;
    }
  }
};

const toAttachment = (row: AttachmentRow, state: AttachmentState): Attachment => {
  const base = {
    id: row.id as AttachmentID,
    filename: row.filename,
    mime: row.mime,
    bytes: row.bytes,
    sha256: row.sha256 === '' ? null : row.sha256,
    createdAt: row.created_at,
    retainUntil: row.retain_until,
    masked: row.masked !== 0,
    state,
  };
  const kind = kindOfStored(row.kind, row.mime);
  switch (kind) {
    case 'image':
      return { ...base, kind, width: row.width ?? 0, height: row.height ?? 0, alt: row.alt };
    case 'video':
      return { ...base, kind, width: row.width, height: row.height };
    case 'file':
      return { ...base, kind };
    default: {
      const _exhaustive: never = kind;
      return _exhaustive;
    }
  }
};

export const toAttachmentRecord = (raw: unknown): Result<AttachmentRecord, StorageUnavailableError> => {
  const parsed = attachmentRowSchema.safeParse(raw);
  return parsed.success ? ok(recordOf(parsed.data)) : err(new StorageUnavailableError({ cause: parsed.error }));
};

const recordOf = (row: AttachmentRow): AttachmentRecord => {
  const lifecycle = toLifecycle(row);
  const state = shownState(lifecycle);
  return { id: row.id as AttachmentID, r2Key: row.r2_key, lifecycle, attachment: state === undefined ? undefined : toAttachment(row, state) };
};

/** Column values that persist a lifecycle state (the inverse of toLifecycle for the marks). */
export const lifecycleColumns = (lifecycle: AttachmentLifecycle, now: EpochMillis) => {
  switch (lifecycle.kind) {
    case 'pending':
      return {};
    case 'attached':
      return { attached_at: lifecycle.attachedAt };
    case 'swept':
      return { swept_at: now, ...(lifecycle.object === 'done' ? { object_deleted_at: now } : {}) };
    case 'deleted':
      return { deleted_at: lifecycle.deletedAt, ...(lifecycle.object === 'done' ? { object_deleted_at: now } : {}) };
    case 'retired':
      return { retired_at: lifecycle.retiredAt, ...(lifecycle.object === 'done' ? { object_deleted_at: now } : {}) };
    default: {
      const _exhaustive: never = lifecycle;
      return _exhaustive;
    }
  }
};
