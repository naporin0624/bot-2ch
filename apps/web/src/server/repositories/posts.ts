import { PostNotFoundError, StorageUnavailableError } from '@bot-2ch/domain/errors';
import { ATTACHMENT_TTL_MS, MAX_POSTS_PER_THREAD } from '@bot-2ch/domain/limits';
import type { Author, PostNo, ThreadID, Trip } from '@bot-2ch/domain/model';
import { errAsync, okAsync, Result, ResultAsync } from 'neverthrow';
import type { DB } from './d1';
import { constraintHit, fromStorage } from './d1';
import type { AppendOutcome, AttachmentRecord, CreateThreadOutcome, KeyLookup, NewPost, OrderedRange, PostRecord, PostRepository, StoredBody } from './ports';
import { attachmentColumnsOf, toAttachmentRecord } from './rows';

// The numbering batch (design spec §4). Every statement after the bump is tied to it through changes(): it runs
// only when the previous statement wrote the expected number of rows, so a 0-row bump writes nothing at all.
// An attachment that is not attachable inserts a NULL attachment_id, which fails NOT NULL and rolls back the batch.

type Statement = D1PreparedStatement;

const insertPostSQL = (noExpr: string) => `INSERT INTO posts (thread_id, no, seq, author_name, author_trip, principal, idempotency_key, body_inline, body_r2_key, body_chars, excerpt, created_at)
  SELECT id, ${noExpr}, (SELECT COALESCE(MAX(seq), 0) + 1 FROM posts), ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10
  FROM threads WHERE id = ?1 AND changes() = 1 RETURNING no`;

const bodyColumns = (body: StoredBody): readonly [string | null, string | null] => {
  switch (body.kind) {
    case 'inline':
      return [body.text, null];
    case 'r2':
      return [null, body.key];
    default: {
      const _exhaustive: never = body;
      return _exhaustive;
    }
  }
};

const insertPost = (d1: D1Database, threadID: ThreadID, post: NewPost, noExpr: string): Statement =>
  d1.prepare(insertPostSQL(noExpr)).bind(threadID, post.author.name, post.author.trip, post.principal, post.idempotencyKey ?? null, ...bodyColumns(post.body), post.bodyChars, post.excerpt, post.now);

/** Rows a follow-up statement is expected to write; the next one is gated on it through changes(). */
type FollowUp = { readonly statement: Statement; readonly writes: number };

/** Builds a follow-up from the rows the one before it wrote, or none when the post has nothing for it. */
type Step = (d1: D1Database, threadID: ThreadID, post: NewPost, previousWrites: number) => FollowUp | undefined;

const attachStep: Step = (d1, threadID, post, previous) =>
  post.attachmentIDs.length === 0
    ? undefined
    : {
        statement: d1
          .prepare(
            `INSERT INTO post_attachments (thread_id, no, idx, attachment_id)
       SELECT t.id, t.post_count, CAST(j.key AS INTEGER),
         (SELECT a.id FROM attachments a WHERE a.id = j.value AND a.attached_at IS NULL AND a.swept_at IS NULL AND a.deleted_at IS NULL
            AND a.uploaded_by_principal = ?3 AND a.created_at > ?4)
       FROM threads t, json_each(?2) j WHERE t.id = ?1 AND changes() = ?5`,
          )
          .bind(threadID, JSON.stringify(post.attachmentIDs), post.principal, post.now - ATTACHMENT_TTL_MS, previous),
        writes: post.attachmentIDs.length,
      };

/** Mentions are distinct (domain parseMentions), so they write exactly one row each. */
const mentionStep: Step = (d1, threadID, post, previous) =>
  post.mentions.length === 0
    ? undefined
    : {
        statement: d1
          .prepare(
            `INSERT INTO post_mentions (trip, seq, thread_id, no)
       SELECT j.value, p.seq, p.thread_id, p.no FROM threads t JOIN posts p ON p.thread_id = t.id AND p.no = t.post_count, json_each(?2) j
       WHERE t.id = ?1 AND changes() = ?3`,
          )
          .bind(threadID, JSON.stringify(post.mentions), previous),
        writes: post.mentions.length,
      };

/** Replies keep only earlier posts, so the rows they write depend on the data: nothing may be gated on them. */
const repliesStep: Step = (d1, threadID, post, previous) =>
  post.replyTo.length === 0
    ? undefined
    : {
        statement: d1
          .prepare(
            `INSERT INTO post_replies (thread_id, from_no, to_no)
       SELECT t.id, t.post_count, j.value FROM threads t, json_each(?2) j WHERE t.id = ?1 AND j.value < t.post_count AND changes() = ?3`,
          )
          .bind(threadID, JSON.stringify(post.replyTo), previous),
        writes: 0,
      };

const stampStep: Step = (d1, threadID, post) =>
  post.attachmentIDs.length === 0
    ? undefined
    : {
        statement: d1
          .prepare(
            `UPDATE attachments SET attached_at = ?2 WHERE attached_at IS NULL AND id IN (
         SELECT attachment_id FROM post_attachments WHERE thread_id = ?1 AND no = (SELECT post_count FROM threads WHERE id = ?1)) RETURNING id`,
          )
          .bind(threadID, post.now),
        writes: 0,
      };

const FOLLOW_UPS: readonly Step[] = [attachStep, mentionStep, repliesStep, stampStep];

/** Statements after the post (1 row), each run only when the one before it wrote what it should. */
const followUps = (d1: D1Database, threadID: ThreadID, post: NewPost): readonly Statement[] =>
  FOLLOW_UPS.reduce<{ readonly statements: readonly Statement[]; readonly writes: number }>(
    (acc, step) => {
      const next = step(d1, threadID, post, acc.writes);
      return next === undefined ? acc : { statements: [...acc.statements, next.statement], writes: next.writes };
    },
    { statements: [], writes: 1 },
  ).statements;

/** A rolled-back batch: tell the driver which conflict it was, or fail as storage. */
const conflictOutcome = <T extends { readonly kind: string }>(error: unknown, keyTaken: T, attachmentRejected: T): ResultAsync<T, StorageUnavailableError> => {
  const hit = constraintHit(error);
  switch (hit) {
    case 'idempotency-key':
      return okAsync(keyTaken);
    case 'attachment':
      return okAsync(attachmentRejected);
    case 'other':
      return errAsync(new StorageUnavailableError({ cause: error }));
    default: {
      const _exhaustive: never = hit;
      return _exhaustive;
    }
  }
};

const runBatch = (d1: D1Database, statements: readonly Statement[]): ResultAsync<readonly D1Result[], unknown> => ResultAsync.fromPromise(d1.batch([...statements]), (error) => error);

type PostRow = {
  readonly thread_id: string;
  readonly no: number;
  readonly author_name: string;
  readonly author_trip: string | null;
  readonly body_inline: string | null;
  readonly body_r2_key: string | null;
  readonly body_chars: number;
  readonly excerpt: string;
  readonly created_at: number;
  readonly deleted_at: number | null;
  readonly deleted_reason: string | null;
};

const POST_COLUMNS = 'thread_id, no, author_name, author_trip, body_inline, body_r2_key, body_chars, excerpt, created_at, deleted_at, deleted_reason';

const storedBody = (row: PostRow): StoredBody => (row.body_r2_key === null ? { kind: 'inline', text: row.body_inline ?? '' } : { kind: 'r2', key: row.body_r2_key });

const toPostRecord = (row: PostRow, attachments: readonly AttachmentRecord[], replyTo: readonly PostNo[]): PostRecord => {
  const common = { threadID: row.thread_id as ThreadID, no: row.no as PostNo, createdAt: row.created_at };
  if (row.deleted_at !== null) return { ...common, state: { kind: 'deleted', deletedAt: row.deleted_at, reason: row.deleted_reason ?? '' } };
  const author: Author = { name: row.author_name, trip: row.author_trip as Trip | null };
  return {
    ...common,
    state: {
      kind: 'visible',
      author,
      body: storedBody(row),
      bodyChars: row.body_chars,
      excerpt: row.excerpt,
      attachments: attachments.flatMap((record) => (record.attachment === undefined ? [] : [record.attachment])),
      replyTo,
    },
  };
};

type AttachmentJoin = Record<string, unknown> & { readonly post_no: number };
type ReplyRow = { readonly from_no: number; readonly to_no: number };

/** Posts with their attachments (in idx order) and replies, read in one batch. */
const withDetails = (d1: D1Database, threadID: ThreadID, posts: readonly PostRow[]): ResultAsync<readonly PostRecord[], StorageUnavailableError> => {
  if (posts.length === 0) return okAsync([]);
  const nos = JSON.stringify(posts.map((row) => row.no));
  return fromStorage(
    d1.batch([
      d1
        .prepare(
          `SELECT pa.no AS post_no, ${attachmentColumnsOf('a')} FROM post_attachments pa JOIN attachments a ON a.id = pa.attachment_id
           WHERE pa.thread_id = ?1 AND pa.no IN (SELECT value FROM json_each(?2)) ORDER BY pa.no, pa.idx`,
        )
        .bind(threadID, nos),
      d1.prepare('SELECT from_no, to_no FROM post_replies WHERE thread_id = ?1 AND from_no IN (SELECT value FROM json_each(?2)) ORDER BY from_no, to_no').bind(threadID, nos),
    ]),
  ).andThen(([attachments, replies]) => {
    const attachmentRows = (attachments?.results ?? []) as readonly AttachmentJoin[];
    const replyRows = (replies?.results ?? []) as readonly ReplyRow[];
    return Result.combine(attachmentRows.map((join) => toAttachmentRecord(join).map((record) => ({ no: join.post_no, record })))).map((records) =>
      posts.map((row) =>
        toPostRecord(
          row,
          records.filter((entry) => entry.no === row.no).map((entry) => entry.record),
          replyRows.filter((reply) => reply.from_no === row.no).map((reply) => reply.to_no as PostNo),
        ),
      ),
    );
  });
};

export const createPostRepository = (db: DB): PostRepository => {
  const d1 = db.$client;
  return {
    findByKey: (principal, key) =>
      fromStorage(d1.prepare('SELECT thread_id, no FROM posts WHERE principal = ? AND idempotency_key = ?').bind(principal, key).first<{ thread_id: string; no: number }>()).map(
        (row): KeyLookup => (row === null ? { kind: 'miss' } : { kind: 'hit', post: { threadID: row.thread_id as ThreadID, no: row.no as PostNo } }),
      ),

    append: (threadID, post) => {
      const bump = d1
        .prepare(
          `UPDATE threads SET post_count = post_count + 1, last_posted_at = ?2
           WHERE id = ?1 AND post_count < ${MAX_POSTS_PER_THREAD} AND is_archived = 0 AND deleted_at IS NULL RETURNING post_count`,
        )
        .bind(threadID, post.now);
      return runBatch(d1, [bump, insertPost(d1, threadID, post, 'post_count'), ...followUps(d1, threadID, post)])
        .map(([bumped]): AppendOutcome => {
          const row = bumped?.results[0] as { post_count: number } | undefined;
          return row === undefined ? { kind: 'notBumped' } : { kind: 'appended', no: row.post_count as PostNo };
        })
        .orElse((error) => conflictOutcome<AppendOutcome>(error, { kind: 'keyTaken' }, { kind: 'attachmentRejected' }));
    },

    createThread: (thread) => {
      const { post } = thread;
      const create = d1
        .prepare(
          `INSERT INTO threads (id, board_slug, title, created_by_principal, created_at, last_posted_at, post_count, is_archived)
           SELECT ?1, slug, ?2, ?3, ?4, ?4, 1, 0 FROM boards WHERE slug = ?5 AND deleted_at IS NULL RETURNING id`,
        )
        .bind(thread.id, thread.title, post.principal, post.now, thread.board);
      return runBatch(d1, [create, insertPost(d1, thread.id, post, '1'), ...followUps(d1, thread.id, post)])
        .map(([created]): CreateThreadOutcome => ((created?.results.length ?? 0) === 1 ? { kind: 'created' } : { kind: 'boardMissing' }))
        .orElse((error) => conflictOutcome<CreateThreadOutcome>(error, { kind: 'keyTaken' }, { kind: 'attachmentRejected' }));
    },

    require: (threadID, no) =>
      fromStorage(d1.prepare(`SELECT ${POST_COLUMNS} FROM posts WHERE thread_id = ? AND no = ?`).bind(threadID, no).first<PostRow>())
        .andThen((row) => (row === null ? errAsync(new PostNotFoundError(threadID, no)) : withDetails(d1, threadID, [row])))
        .andThen(([record]) => (record === undefined ? errAsync(new PostNotFoundError(threadID, no)) : okAsync(record))),

    range: (threadID, range: OrderedRange) =>
      fromStorage(
        d1
          .prepare(`SELECT ${POST_COLUMNS} FROM posts WHERE thread_id = ?1 AND no BETWEEN ?2 AND ?3 ORDER BY no ${range.fromEnd ? 'DESC' : 'ASC'} LIMIT ?4`)
          .bind(threadID, range.from, range.to, range.limit)
          .all<PostRow>(),
      )
        .map(({ results }) => results.toSorted((a, b) => (range.order === 'asc' ? a.no - b.no : b.no - a.no)))
        .andThen((rows) => withDetails(d1, threadID, rows)),
  };
};
