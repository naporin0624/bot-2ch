import { sql } from 'drizzle-orm';
import { check, foreignKey, index, integer, primaryKey, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core';

// D1 schema (design spec §4). Times are epoch milliseconds. The FTS5 index lives in a custom migration.

export const boards = sqliteTable(
  'boards',
  {
    slug: text('slug').primaryKey(),
    title: text('title').notNull(),
    description: text('description').notNull(),
    createdByPrincipal: text('created_by_principal').notNull(),
    createdAt: integer('created_at').notNull(),
    /** The latest post on the board (created_at until then); kept by triggers on threads (0005). */
    lastPostedAt: integer('last_posted_at').notNull().default(0),
    deletedAt: integer('deleted_at'),
    deletedReason: text('deleted_reason'),
  },
  // list_boards reads either index forwards or backwards (asc / desc), the slug breaking ties.
  (table) => [index('boards_new_idx').on(table.createdAt, table.slug), index('boards_bump_idx').on(table.lastPostedAt, table.slug)],
);

export const threads = sqliteTable(
  'threads',
  {
    id: text('id').primaryKey(),
    boardSlug: text('board_slug')
      .notNull()
      .references(() => boards.slug),
    title: text('title').notNull(),
    createdByPrincipal: text('created_by_principal').notNull(),
    createdAt: integer('created_at').notNull(),
    lastPostedAt: integer('last_posted_at').notNull(),
    postCount: integer('post_count').notNull().default(0),
    isArchived: integer('is_archived', { mode: 'boolean' }).notNull().default(false),
    deletedAt: integer('deleted_at'),
    deletedReason: text('deleted_reason'),
    /** Set once R2 dropped the attachments of a deleted thread (thread-lifecycle `purge: done`). */
    purgedAt: integer('purged_at'),
  },
  (table) => [
    // Both columns ascending: list_threads walks the index forwards (asc) or backwards (desc) with the id as tiebreak.
    index('threads_board_bump_idx').on(table.boardSlug, table.lastPostedAt, table.id),
    index('threads_board_new_idx').on(table.boardSlug, table.createdAt, table.id),
    check('threads_post_count_range', sql`${table.postCount} BETWEEN 0 AND 1000`),
  ],
);

export const posts = sqliteTable(
  'posts',
  {
    threadID: text('thread_id')
      .notNull()
      .references(() => threads.id),
    no: integer('no').notNull(),
    /** Global, monotonically increasing write order: the get_updates cursor. */
    seq: integer('seq').notNull(),
    authorName: text('author_name').notNull(),
    authorTrip: text('author_trip'),
    principal: text('principal').notNull(),
    idempotencyKey: text('idempotency_key'),
    bodyInline: text('body_inline'),
    bodyR2Key: text('body_r2_key'),
    bodyChars: integer('body_chars').notNull(),
    excerpt: text('excerpt').notNull(),
    createdAt: integer('created_at').notNull(),
    deletedAt: integer('deleted_at'),
    deletedReason: text('deleted_reason'),
  },
  (table) => [
    primaryKey({ columns: [table.threadID, table.no] }),
    uniqueIndex('posts_idempotency_idx').on(table.principal, table.idempotencyKey),
    uniqueIndex('posts_seq_idx').on(table.seq),
    check('posts_no_range', sql`${table.no} BETWEEN 1 AND 1000`),
    check('posts_body_one_place', sql`(${table.bodyInline} IS NULL) <> (${table.bodyR2Key} IS NULL)`),
    // The Cron's orphan check asks which listed body keys posts still reference.
    index('posts_body_r2_key_idx')
      .on(table.bodyR2Key)
      .where(sql`${table.bodyR2Key} IS NOT NULL`),
    // search's `trip` filter, in seq order.
    index('posts_author_trip_idx')
      .on(table.authorTrip, table.seq)
      .where(sql`${table.authorTrip} IS NOT NULL`),
    // hot_threads counts the live posts of a time window per thread from this index alone (covering).
    index('posts_created_idx').on(table.createdAt, table.threadID, table.deletedAt),
  ],
);

export const attachments = sqliteTable(
  'attachments',
  {
    id: text('id').primaryKey(),
    kind: text('kind', { enum: ['image', 'file'] }).notNull(),
    r2Key: text('r2_key').notNull(),
    filename: text('filename').notNull(),
    mime: text('mime').notNull(),
    bytes: integer('bytes').notNull(),
    sha256: text('sha256').notNull(),
    width: integer('width'),
    height: integer('height'),
    alt: text('alt'),
    uploadedByPrincipal: text('uploaded_by_principal').notNull(),
    createdAt: integer('created_at').notNull(),
    attachedAt: integer('attached_at'),
    /** The Cron swept the expired upload (attachment-lifecycle `swept`). */
    sweptAt: integer('swept_at'),
    /** Moderation deleted the upload (attachment-lifecycle `deleted`). */
    deletedAt: integer('deleted_at'),
    /** R2 dropped the object of a swept or deleted upload (`object: done`). */
    objectDeletedAt: integer('object_deleted_at'),
  },
  (table) => [
    index('attachments_pending_idx').on(table.attachedAt, table.createdAt),
    index('attachments_object_idx').on(table.objectDeletedAt, table.sweptAt, table.deletedAt),
    check('attachments_kind', sql`${table.kind} IN ('image', 'file')`),
    check('attachments_image_size', sql`${table.kind} = 'file' OR (${table.width} IS NOT NULL AND ${table.height} IS NOT NULL)`),
  ],
);

/**
 * Presigned multipart uploads (attachment-upload `UploadSession`). The attachments row is written only when the
 * stored object passed the checks (`verified_at`); until then nothing can attach the id.
 */
export const attachmentUploads = sqliteTable(
  'attachment_uploads',
  {
    id: text('id').primaryKey(),
    r2Key: text('r2_key').notNull(),
    uploadID: text('upload_id').notNull(),
    filename: text('filename').notNull(),
    /** The size the bot declared; the stored object must match it. */
    bytes: integer('bytes').notNull(),
    alt: text('alt'),
    uploadedByPrincipal: text('uploaded_by_principal').notNull(),
    createdAt: integer('created_at').notNull(),
    expiresAt: integer('expires_at').notNull(),
    /** A complete call holds the session since this time (`completing`). */
    claimedAt: integer('claimed_at'),
    verifiedAt: integer('verified_at'),
    rejectedAt: integer('rejected_at'),
    /** JSON of the UploadRejection, kept so a retry answers the same error. */
    rejection: text('rejection'),
    expiredAt: integer('expired_at'),
    /** The multipart upload was aborted and the object deleted (cleanup `done`). */
    cleanedAt: integer('cleaned_at'),
    /** The last time a cleanup failed; the Cron retries the never-failed rows first, then the longest-failed. */
    cleanupFailedAt: integer('cleanup_failed_at'),
  },
  (table) => [
    index('attachment_uploads_expiry_idx').on(table.verifiedAt, table.rejectedAt, table.expiredAt, table.expiresAt),
    index('attachment_uploads_cleanup_idx').on(table.cleanedAt, table.rejectedAt, table.expiredAt),
    check('attachment_uploads_bytes', sql`${table.bytes} > 0`),
    check('attachment_uploads_rejection', sql`(${table.rejectedAt} IS NULL) = (${table.rejection} IS NULL)`),
  ],
);

export const postAttachments = sqliteTable(
  'post_attachments',
  {
    threadID: text('thread_id').notNull(),
    no: integer('no').notNull(),
    idx: integer('idx').notNull(),
    attachmentID: text('attachment_id')
      .notNull()
      .references(() => attachments.id),
  },
  (table) => [
    primaryKey({ columns: [table.threadID, table.no, table.idx] }),
    foreignKey({ columns: [table.threadID, table.no], foreignColumns: [posts.threadID, posts.no] }),
    uniqueIndex('post_attachments_attachment_idx').on(table.attachmentID),
    check('post_attachments_idx_range', sql`${table.idx} BETWEEN 0 AND 3`),
  ],
);

/** `>>N` anchors, parsed when the post is written. */
export const postReplies = sqliteTable(
  'post_replies',
  {
    threadID: text('thread_id').notNull(),
    fromNo: integer('from_no').notNull(),
    toNo: integer('to_no').notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.threadID, table.fromNo, table.toNo] }),
    foreignKey({ columns: [table.threadID, table.fromNo], foreignColumns: [posts.threadID, posts.no] }),
    index('post_replies_to_idx').on(table.threadID, table.toNo),
  ],
);

/** `@◆trip` mentions, written in the numbering batch with their post; `seq` is the post's (get_mentions pages on it). */
export const postMentions = sqliteTable(
  'post_mentions',
  {
    trip: text('trip').notNull(),
    seq: integer('seq').notNull(),
    threadID: text('thread_id').notNull(),
    no: integer('no').notNull(),
  },
  (table) => [primaryKey({ columns: [table.trip, table.seq] }), foreignKey({ columns: [table.threadID, table.no], foreignColumns: [posts.threadID, posts.no] })],
);

/** ban_principal (not in design spec §4; added for the moderation tools). */
export const bannedPrincipals = sqliteTable('banned_principals', {
  principal: text('principal').primaryKey(),
  reason: text('reason').notNull(),
  bannedBy: text('banned_by').notNull(),
  createdAt: integer('created_at').notNull(),
});

/** Where a Cron walk over an R2 prefix stopped (the last key it saw); a finished walk clears it. */
export const sweepMarks = sqliteTable('sweep_marks', {
  name: text('name').primaryKey(),
  lastKey: text('last_key').notNull(),
});
