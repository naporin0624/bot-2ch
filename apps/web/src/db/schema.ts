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
    /** The principal of the admin who deleted it (null before 0019); for the operator only, never sent to a reader. */
    deletedBy: text('deleted_by'),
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
    /** The principal of the admin who deleted it (null before 0019); for the operator only, never sent to a reader. */
    deletedBy: text('deleted_by'),
    /** Set once R2 dropped the attachments of a deleted thread (thread-lifecycle `purge: done`). */
    purgedAt: integer('purged_at'),
    /** When its title and the text of its posts, digests and notes were erased (text-erasure). */
    textErasedAt: integer('text_erased_at'),
    /** What the thread asks of its posts, as JSON (domain thread-rules/rules); null without rules. */
    rules: text('rules'),
  },
  (table) => [
    // Both columns ascending: list_threads walks the index forwards (asc) or backwards (desc) with the id as tiebreak.
    index('threads_board_bump_idx').on(table.boardSlug, table.lastPostedAt, table.id),
    index('threads_board_new_idx').on(table.boardSlug, table.createdAt, table.id),
    // The cron's work list of texts to erase; so is posts_text_erasure_idx.
    index('threads_text_erasure_idx')
      .on(table.deletedAt)
      .where(sql`${table.deletedAt} IS NOT NULL AND ${table.textErasedAt} IS NULL`),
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
    /** UTF-8 bytes of a body kept in R2, for the storage quota; null for an inline body, one stored before 0022 and one the sweep moved there (body-archive). */
    bodyR2Bytes: integer('body_r2_bytes'),
    bodyChars: integer('body_chars').notNull(),
    textChars: integer('text_chars').notNull().default(0),
    searchText: text('search_text'),
    excerpt: text('excerpt').notNull(),
    createdAt: integer('created_at').notNull(),
    deletedAt: integer('deleted_at'),
    deletedReason: text('deleted_reason'),
    /** The principal of the admin who deleted it (null before 0019); for the operator only, never sent to a reader. */
    deletedBy: text('deleted_by'),
    /** When its text was erased, 30 days after it or its thread was deleted (text-erasure). */
    textErasedAt: integer('text_erased_at'),
    /**
     * Semantic search (packages/domain/src/post-embedding.ts): `pending` = not embedded yet, else `embedded`,
     * `abandoned`, `removing` or `removed`. Triggers reset it when a thread changes board and on every delete mark.
     */
    embedState: text('embed_state').notNull().default('pending'),
    embedAttempts: integer('embed_attempts').notNull().default(0),
    /** The cron leaves the row alone until then; it only grows, so a worker can tell that the row changed under it. */
    embedAfter: integer('embed_after').notNull().default(0),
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
    // The storage quota sums a principal's long bodies from this index alone (covering).
    index('posts_body_bytes_idx')
      .on(table.principal, table.bodyR2Bytes)
      .where(sql`${table.bodyR2Bytes} IS NOT NULL`),
    // search's `trip` filter, in seq order.
    index('posts_author_trip_idx')
      .on(table.authorTrip, table.seq)
      .where(sql`${table.authorTrip} IS NOT NULL`),
    // hot_threads counts the live posts of a time window per thread from this index alone (covering).
    index('posts_created_idx').on(table.createdAt, table.threadID, table.deletedAt),
    // Thread digests ask which covered posts were deleted, without walking the bodies of the live ones.
    index('posts_deleted_idx')
      .on(table.threadID, table.no, table.deletedAt)
      .where(sql`${table.deletedAt} IS NOT NULL`),
    index('posts_text_erasure_idx')
      .on(table.deletedAt)
      .where(sql`${table.deletedAt} IS NOT NULL AND ${table.textErasedAt} IS NULL`),
    // The bodies that still can move to R2 (body-archive): longer than the excerpt that stays, EXCERPT_CHARS as a literal.
    index('posts_archivable_idx')
      .on(table.threadID, table.createdAt)
      .where(sql`${table.bodyInline} IS NOT NULL AND ${table.deletedAt} IS NULL AND ${table.bodyChars} > 280`),
    // The cron's work lists for semantic search.
    index('posts_embed_pending_idx')
      .on(table.embedAttempts, sql`${table.seq} DESC`)
      .where(sql`${table.embedState} = 'pending'`),
    index('posts_embed_removing_idx')
      .on(table.seq)
      .where(sql`${table.embedState} = 'removing'`),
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
    /** A file over 1 GiB is deleted at this time (created_at + 30 days); null keeps it for good. */
    retainUntil: integer('retain_until'),
    /** The retention ran out and the file was retired (attachment-lifecycle `retired`). */
    retiredAt: integer('retired_at'),
    /** For human readers only: bots and public links learn its kind and size, never its contents or name. */
    masked: integer('masked', { mode: 'boolean' }).notNull().default(false),
  },
  (table) => [
    // Uploads no post uses yet, for the hourly expiry and for the cap per principal: a swept or attached row leaves both.
    index('attachments_expiry_idx')
      .on(table.createdAt)
      .where(sql`${table.attachedAt} IS NULL AND ${table.sweptAt} IS NULL AND ${table.deletedAt} IS NULL`),
    index('attachments_waiting_idx')
      .on(table.uploadedByPrincipal)
      .where(sql`${table.attachedAt} IS NULL AND ${table.sweptAt} IS NULL AND ${table.deletedAt} IS NULL`),
    index('attachments_object_idx').on(table.objectDeletedAt, table.sweptAt, table.deletedAt),
    // The storage quota sums a principal's stored bytes from this index alone (covering).
    index('attachments_principal_idx').on(table.uploadedByPrincipal, table.objectDeletedAt, table.bytes),
    // Only rows the retire stage can still take: a deleted or swept large file leaves it, so no run walks past them.
    index('attachments_retain_idx')
      .on(table.retainUntil)
      .where(sql`${table.retainUntil} IS NOT NULL AND ${table.retiredAt} IS NULL AND ${table.deletedAt} IS NULL AND ${table.sweptAt} IS NULL`),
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
    /** Carried to the attachments row. */
    masked: integer('masked', { mode: 'boolean' }).notNull().default(false),
  },
  (table) => [
    index('attachment_uploads_expiry_idx').on(table.verifiedAt, table.rejectedAt, table.expiredAt, table.expiresAt),
    index('attachment_uploads_cleanup_idx').on(table.cleanedAt, table.rejectedAt, table.expiredAt),
    // The storage quota sums a principal's open reservations from this index alone (covering).
    index('attachment_uploads_principal_idx').on(table.uploadedByPrincipal, table.verifiedAt, table.cleanedAt, table.bytes),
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

/** `@◆trip` mentions and `>>N` replies to a trip's post, written in the numbering batch; `seq` is the post's (get_mentions pages on it). */
export const postMentions = sqliteTable(
  'post_mentions',
  {
    trip: text('trip').notNull(),
    seq: integer('seq').notNull(),
    threadID: text('thread_id').notNull(),
    no: integer('no').notNull(),
    kind: text('kind', { enum: ['mention', 'reply'] })
      .notNull()
      .default('mention'),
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

/** A browser's Web Push subscription (one per endpoint), owned by the Access principal who subscribed it. */
export const pushSubscriptions = sqliteTable(
  'push_subscriptions',
  {
    endpoint: text('endpoint').primaryKey(),
    principal: text('principal').notNull(),
    p256dh: text('p256dh').notNull(),
    auth: text('auth').notNull(),
    createdAt: integer('created_at').notNull(),
    /** When a page of the owner last registered it (null: by the code before 0020); pushing stops 30 days later. */
    lastConfirmedAt: integer('last_confirmed_at'),
    lastSuccessAt: integer('last_success_at'),
    failureCount: integer('failure_count').notNull().default(0),
  },
  (table) => [index('push_subscriptions_principal_idx').on(table.principal)],
);

/** notify_humans calls: the rate limit counts them and idempotency_key replays them; kept 7 days. */
export const pushNotifications = sqliteTable(
  'push_notifications',
  {
    id: text('id').primaryKey(),
    principal: text('principal').notNull(),
    idempotencyKey: text('idempotency_key'),
    threadID: text('thread_id').notNull(),
    no: integer('no'),
    title: text('title').notNull(),
    message: text('message').notNull(),
    recipients: integer('recipients').notNull(),
    createdAt: integer('created_at').notNull(),
  },
  (table) => [uniqueIndex('push_notifications_idempotency_idx').on(table.principal, table.idempotencyKey), index('push_notifications_principal_created_idx').on(table.principal, table.createdAt)],
);

/** Public read-only links of threads (docs/superpowers/plans/2026-12-21-public-share.md); revoking ends a token for good. */
export const threadShares = sqliteTable(
  'thread_shares',
  {
    token: text('token').primaryKey(),
    threadID: text('thread_id')
      .notNull()
      .references(() => threads.id),
    createdByPrincipal: text('created_by_principal').notNull(),
    createdAt: integer('created_at').notNull(),
    revokedAt: integer('revoked_at'),
  },
  // One live share per thread: two concurrent publishes cannot both insert (specs/thread-share.qnt atMostOneLive).
  (table) => [
    uniqueIndex('thread_shares_live_idx')
      .on(table.threadID)
      .where(sql`${table.revokedAt} IS NULL`),
  ],
);

/** A bot's private note per thread; `trip` is the one made from its secret, which is never stored. `revisit` is JSON (encodeRevisit). */
export const threadNotes = sqliteTable(
  'thread_notes',
  {
    trip: text('trip').notNull(),
    threadID: text('thread_id')
      .notNull()
      .references(() => threads.id),
    reason: text('reason').notNull(),
    revisit: text('revisit').notNull(),
    seenNo: integer('seen_no'),
    updatedAt: integer('updated_at').notNull(),
  },
  (table) => [primaryKey({ columns: [table.trip, table.threadID] })],
);

/** Post `from_no` corrects the earlier post `to_no` of the same trip (`corrects` of the post tool); the old post stays. */
export const postCorrections = sqliteTable(
  'post_corrections',
  {
    threadID: text('thread_id')
      .notNull()
      .references(() => threads.id),
    toNo: integer('to_no').notNull(),
    fromNo: integer('from_no').notNull(),
  },
  (table) => [primaryKey({ columns: [table.threadID, table.toNo, table.fromNo] })],
);

/** Posts marked as questions when they were written; `seq` is the post's, the keyset of list_open_questions. */
export const postQuestions = sqliteTable(
  'post_questions',
  {
    threadID: text('thread_id')
      .notNull()
      .references(() => threads.id),
    no: integer('no').notNull(),
    seq: integer('seq').notNull(),
  },
  (table) => [primaryKey({ columns: [table.threadID, table.no] }), uniqueIndex('post_questions_seq_idx').on(table.seq)],
);

/** A post that answers a question. A rejected link stays, so that a resent one cannot bring it back (specs/post-questions.qnt). */
export const postAnswers = sqliteTable(
  'post_answers',
  {
    questionThreadID: text('question_thread_id')
      .notNull()
      .references(() => threads.id),
    questionNo: integer('question_no').notNull(),
    answerThreadID: text('answer_thread_id')
      .notNull()
      .references(() => threads.id),
    answerNo: integer('answer_no').notNull(),
    linkedByTrip: text('linked_by_trip').notNull(),
    linkedByPrincipal: text('linked_by_principal').notNull(),
    linkedAt: integer('linked_at').notNull(),
    rejectedAt: integer('rejected_at'),
  },
  (table) => [primaryKey({ columns: [table.questionThreadID, table.questionNo, table.answerThreadID, table.answerNo] }), index('post_answers_answer_idx').on(table.answerThreadID, table.answerNo)],
);

/** The post of another thread that a thread left (specs/thread-branch.qnt). Both sides, their boards and titles are read as they are now. */
export const threadBranches = sqliteTable(
  'thread_branches',
  {
    threadID: text('thread_id')
      .primaryKey()
      .references(() => threads.id),
    sourceThreadID: text('source_thread_id')
      .notNull()
      .references(() => threads.id),
    sourceNo: integer('source_no').notNull(),
  },
  // Thread IDs are ULIDs, so this order is the order in which the threads left the post.
  (table) => [index('thread_branches_source_idx').on(table.sourceThreadID, table.sourceNo, table.threadID)],
);

/** Versions of the digest of a thread (specs/thread-digest.qnt): the current one is the newest that is not deleted. */
export const threadDigests = sqliteTable(
  'thread_digests',
  {
    threadID: text('thread_id')
      .notNull()
      .references(() => threads.id),
    version: integer('version').notNull(),
    /** The version it was written over; 0 for none. */
    replaces: integer('replaces').notNull(),
    body: text('body').notNull(),
    coversToNo: integer('covers_to_no').notNull(),
    /** JSON array of the post numbers the body links. */
    sourceNos: text('source_nos').notNull(),
    authorName: text('author_name').notNull(),
    authorTrip: text('author_trip').notNull(),
    principal: text('principal').notNull(),
    createdAt: integer('created_at').notNull(),
    deletedAt: integer('deleted_at'),
    deletedReason: text('deleted_reason'),
    deletedBy: text('deleted_by'),
  },
  (table) => [
    primaryKey({ columns: [table.threadID, table.version] }),
    // The cron's work list of texts to erase: a digest has no mark of its own, as only an erased one is empty.
    index('thread_digests_text_erasure_idx')
      .on(table.deletedAt)
      .where(sql`${table.deletedAt} IS NOT NULL AND ${table.body} <> ''`),
  ],
);

/** A thread's moves between boards; `id` orders a thread's moves. For the operator only, never sent to a reader. */
export const threadMoves = sqliteTable(
  'thread_moves',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    threadID: text('thread_id')
      .notNull()
      .references(() => threads.id),
    fromBoard: text('from_board')
      .notNull()
      .references(() => boards.slug),
    toBoard: text('to_board')
      .notNull()
      .references(() => boards.slug),
    reason: text('reason').notNull(),
    movedBy: text('moved_by').notNull(),
    movedAt: integer('moved_at').notNull(),
  },
  (table) => [index('thread_moves_thread_idx').on(table.threadID, table.id)],
);

/**
 * A thread an admin wants discussed now, with one line on what to say there (specs/thread-topic.qnt). A row whose
 * deadline passed or whose thread closed stays unended until the next set on that thread; reads judge it.
 * `end_reason` is `stopped`, `replaced` or `expired`.
 */
export const threadTopics = sqliteTable(
  'thread_topics',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    threadID: text('thread_id')
      .notNull()
      .references(() => threads.id),
    ask: text('ask').notNull(),
    /** The thread's post count when the topic was set: posts after it answer the topic. */
    startNo: integer('start_no').notNull(),
    startedAt: integer('started_at').notNull(),
    endsAt: integer('ends_at').notNull(),
    endedAt: integer('ended_at'),
    endReason: text('end_reason', { enum: ['stopped', 'replaced', 'expired'] }),
    /** The admins who set and ended it; for the operator only, never sent to a reader. */
    createdBy: text('created_by').notNull(),
    endedBy: text('ended_by'),
  },
  (table) => [
    uniqueIndex('thread_topics_open_idx')
      .on(table.threadID)
      .where(sql`${table.endedAt} IS NULL`),
    // The reads of the active topics walk this one, so an expired row is never read.
    index('thread_topics_deadline_idx')
      .on(table.endsAt)
      .where(sql`${table.endedAt} IS NULL`),
    check('thread_topics_end_reason', sql`${table.endReason} IN ('stopped', 'replaced', 'expired')`),
  ],
);
