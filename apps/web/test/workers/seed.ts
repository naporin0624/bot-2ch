import { applyD1Migrations } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import type { BoardSlug, Principal, ThreadID } from '@bot-2ch/domain/model';
import { createDB } from '../../src/server/repositories/d1';

// Shared setup for the repository tests: a migrated, empty D1 and small row builders.

export const SLUG = 'news' as BoardSlug;
export const THREAD = '01JFZ8Y3X5K7M9N0P1Q2R3S4TA' as ThreadID;
export const OTHER_THREAD = '01JFZ8Y3X5K7M9N0P1Q2R3S4TB' as ThreadID;
export const ALICE = 'alice' as Principal;
export const BOB = 'bob' as Principal;
export const NOW = 1_700_000_000_000;

const TABLES = [
  'push_subscriptions',
  'push_notifications',
  'thread_shares',
  'thread_notes',
  'thread_digests',
  'post_mentions',
  'post_replies',
  'post_corrections',
  'post_answers',
  'post_questions',
  'post_attachments',
  'posts',
  'attachment_uploads',
  'attachments',
  'thread_topics',
  'thread_moves',
  'thread_branches',
  'threads',
  'boards',
  'banned_principals',
];

export const resetDB = async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
  await env.DB.batch(TABLES.map((table) => env.DB.prepare(`DELETE FROM ${table}`)));
  return createDB(env.DB);
};

export const seedBoard = async (slug: string = SLUG, fields: { readonly createdAt?: number; readonly lastPostedAt?: number; readonly deletedAt?: number } = {}) => {
  await env.DB.prepare('INSERT INTO boards (slug, title, description, created_by_principal, created_at, last_posted_at, deleted_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .bind(slug, slug.toUpperCase(), '', 'admin', fields.createdAt ?? NOW, fields.lastPostedAt ?? fields.createdAt ?? NOW, fields.deletedAt ?? null)
    .run();
};

export type ThreadSeed = {
  readonly board?: string;
  readonly postCount?: number;
  readonly archived?: boolean;
  readonly deletedAt?: number;
  readonly purgedAt?: number;
  readonly createdAt?: number;
  readonly lastPostedAt?: number;
  readonly title?: string;
};

export const seedThread = async (threadID: string, fields: ThreadSeed = {}) => {
  await env.DB.prepare(
    'INSERT INTO threads (id, board_slug, title, created_by_principal, created_at, last_posted_at, post_count, is_archived, deleted_at, purged_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
  )
    .bind(
      threadID,
      fields.board ?? SLUG,
      fields.title ?? 't',
      'admin',
      fields.createdAt ?? NOW,
      fields.lastPostedAt ?? NOW,
      fields.postCount ?? 0,
      fields.archived === true ? 1 : 0,
      fields.deletedAt ?? null,
      fields.purgedAt ?? null,
    )
    .run();
};

export type AttachmentSeed = {
  readonly kind?: 'image' | 'file';
  readonly by?: string;
  readonly bytes?: number;
  readonly createdAt?: number;
  readonly attachedAt?: number;
  readonly sweptAt?: number;
  readonly deletedAt?: number;
  readonly objectDeletedAt?: number;
  readonly retainUntil?: number;
  readonly retiredAt?: number;
};

/** mime, width, height of the seeded bytes: a 4x3 png, or an opaque file. */
const contentColumns = (kind: 'image' | 'file'): readonly [string, number | null, number | null] => (kind === 'image' ? ['image/png', 4, 3] : ['application/octet-stream', null, null]);

/** uploaded_by_principal, created_at, attached_at, swept_at, deleted_at, object_deleted_at, retain_until, retired_at. */
const lifecycleColumns = (fields: AttachmentSeed): readonly [string, number, number | null, number | null, number | null, number | null, number | null, number | null] => [
  fields.by ?? ALICE,
  fields.createdAt ?? NOW,
  fields.attachedAt ?? null,
  fields.sweptAt ?? null,
  fields.deletedAt ?? null,
  fields.objectDeletedAt ?? null,
  fields.retainUntil ?? null,
  fields.retiredAt ?? null,
];

export const seedAttachment = async (id: string, fields: AttachmentSeed = {}) => {
  const kind = fields.kind ?? 'file';
  await env.DB.prepare(
    `INSERT INTO attachments (id, kind, r2_key, filename, mime, bytes, sha256, width, height, alt, uploaded_by_principal, created_at, attached_at, swept_at, deleted_at, object_deleted_at, retain_until, retired_at)
     VALUES (?, ?, ?, 'f.bin', ?, ?, 'abc', ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(id, kind, `files/${id}`, contentColumns(kind)[0], fields.bytes ?? 3, ...contentColumns(kind).slice(1), ...lifecycleColumns(fields))
    .run();
};
