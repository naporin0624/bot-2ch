import type { CorrectionTarget } from '@bot-2ch/domain/corrections';
import { PostNotFoundError, StorageUnavailableError } from '@bot-2ch/domain/errors';
import { ATTACHMENT_TTL_MS, MAX_POSTS_PER_THREAD } from '@bot-2ch/domain/limits';
import type { Author, BranchLinks, PostNo, QuestionLinks, ThreadID, Trip } from '@bot-2ch/domain/model';
import { fitsQuota } from '@bot-2ch/domain/storage-quota';
import { toStoredRules } from '@bot-2ch/domain/thread-rules/rules';
import { errAsync, okAsync, Result, ResultAsync } from 'neverthrow';
import { usedBytes, withinQuota } from './attachments';
import type { Condition } from './attachments';
import type { DB } from './d1';
import { constraintHit, fromStorage, prepare } from './d1';
import type { ConstraintHit } from './d1';
import { correctedByIn, correctionsStatement } from './corrections';
import type {
  AppendOutcome,
  AttachmentRecord,
  BannedPrincipal,
  CreateThreadOutcome,
  KeyLookup,
  NewBody,
  NewPost,
  NewThread,
  OrderedRange,
  OverQuota,
  PostRecord,
  PostRepository,
  StoredBody,
} from './ports';
import { postFactsIn, postFactsStatement, questionLinksIn, questionLinksStatement } from './questions';
import { answerableQuestionSQL, keysJSON } from './questions-sql';
import { branchesIn, branchesStatement } from './thread-branches';
import { insertBranchSQL } from './thread-branches-sql';
import { attachmentColumnsOf, toAttachmentRecord } from './rows';

// The numbering batch (design spec §4). Every statement after the bump is tied to it through changes(): it runs
// only when the previous statement wrote the expected number of rows, so a 0-row bump writes nothing at all.
// An attachment that is not attachable inserts a NULL attachment_id, which fails NOT NULL and rolls back the batch.

type Statement = D1PreparedStatement;

const insertPostSQL = (
  noExpr: string,
) => `INSERT INTO posts (thread_id, no, seq, author_name, author_trip, principal, idempotency_key, body_inline, body_r2_key, body_r2_bytes, body_chars, excerpt, created_at, text_chars, search_text)
  SELECT id, ${noExpr}, (SELECT COALESCE(MAX(seq), 0) + 1 FROM posts), ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13
  FROM threads WHERE id = ?1 AND changes() = 1 RETURNING no`;

/** body_inline, body_r2_key, body_r2_bytes. */
const bodyColumns = (body: NewBody): readonly [string | null, string | null, number | null] => {
  switch (body.kind) {
    case 'inline':
      return [body.text, null, null];
    case 'r2':
      return [null, body.key, body.bytes];
    default: {
      const _exhaustive: never = body;
      return _exhaustive;
    }
  }
};

const insertPost = (d1: D1Database, threadID: ThreadID, post: NewPost, noExpr: string): Statement =>
  d1
    .prepare(insertPostSQL(noExpr))
    .bind(
      threadID,
      post.author.name,
      post.author.trip,
      post.principal,
      post.idempotencyKey ?? null,
      ...bodyColumns(post.body),
      post.bodyChars,
      post.excerpt,
      post.now,
      post.textChars,
      post.searchText,
    );

const BANNED = 'EXISTS (SELECT 1 FROM banned_principals WHERE principal = ?)';

/** An inline body takes no room in R2, so it always fits. */
const roomOf = ({ body, principal }: NewPost): Condition => (body.kind === 'inline' ? { sql: 'TRUE', params: [] } : withinQuota(principal, body.bytes, body.quota));

/** Whether the principal may write this now, asked by the first statement of the batch: saving a long body takes a while after the guard. */
const admissionOf = (post: NewPost): Condition => {
  const room = roomOf(post);
  return { sql: `NOT ${BANNED} AND ${room.sql}`, params: [post.principal, ...room.params] };
};

/** Opens the batch of a post: writes no row unless the thread takes posts and the write is admitted. */
const bumpThread = (d1: D1Database, threadID: ThreadID, post: NewPost): Statement => {
  const admission = admissionOf(post);
  return d1
    .prepare(
      `UPDATE threads SET post_count = post_count + 1, last_posted_at = ?
       WHERE id = ? AND post_count < ${MAX_POSTS_PER_THREAD} AND is_archived = 0 AND deleted_at IS NULL AND ${admission.sql} RETURNING post_count`,
    )
    .bind(post.now, threadID, ...admission.params);
};

/** Opens the batch of a new thread: writes no row unless the board is live and the first post is admitted. */
const insertThread = (d1: D1Database, { id, board, title, rules = [], post }: NewThread): Statement => {
  const admission = admissionOf(post);
  return d1
    .prepare(
      `INSERT INTO threads (id, board_slug, title, created_by_principal, created_at, last_posted_at, post_count, is_archived, rules)
       SELECT ?, slug, ?, ?, ?, ?, 1, 0, ? FROM boards WHERE slug = ? AND deleted_at IS NULL AND ${admission.sql} RETURNING id`,
    )
    .bind(id, title, post.principal, post.now, post.now, toStoredRules(rules) ?? null, board, ...admission.params);
};

/**
 * After the post, so that a resend meets its idempotency key first and is answered as such even when the source is gone
 * by now. Writes the one row that the first follow-up is gated on, like the post.
 */
const insertBranch = (d1: D1Database, { id, branchFrom }: NewThread): readonly Statement[] => {
  if (branchFrom === undefined) return [];
  const { sql, binds } = insertBranchSQL(id, branchFrom);
  return [prepare(d1, sql, binds)];
};

/** Last in the batch, so it gates nothing: the ban and what the principal stores, to tell a refused write from a missing thread or board. */
const admissionProbe = (d1: D1Database, { body, principal }: NewPost): Statement => {
  const used = body.kind === 'inline' ? { sql: '0', params: [] } : usedBytes(principal);
  return d1.prepare(`SELECT ${BANNED} AS banned, ${used.sql} AS used`).bind(principal, ...used.params);
};

/** The batch wrote nothing: why the principal was refused, by what the probe read. */
const refusalOf = ({ body }: NewPost, results: readonly D1Result[]): BannedPrincipal | OverQuota | undefined => {
  const probe = results.at(-1)?.results[0] as { banned: number; used: number } | undefined;
  if (probe === undefined) return undefined;
  if (probe.banned === 1) return { kind: 'banned' };
  if (body.kind === 'inline' || fitsQuota(probe.used, body.bytes, body.quota.quotaBytes)) return undefined;
  return { kind: 'overQuota', usedBytes: probe.used };
};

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

/**
 * The same conditions as checkCorrections, inside the batch: a post that fails them inserts a NULL to_no, which fails
 * NOT NULL and rolls back everything. So it writes exactly one row per corrected post.
 */
const correctStep: Step = (d1, threadID, post, previous) =>
  post.corrects.length === 0
    ? undefined
    : {
        statement: d1
          .prepare(
            `INSERT INTO post_corrections (thread_id, to_no, from_no)
       SELECT t.id,
         (SELECT target.no FROM posts target WHERE target.thread_id = t.id AND target.no = j.value AND target.no < t.post_count
            AND target.author_trip = ?3 AND target.deleted_at IS NULL),
         t.post_count
       FROM threads t, json_each(?2) j WHERE t.id = ?1 AND changes() = ?4`,
          )
          .bind(threadID, JSON.stringify(post.corrects), post.author.trip, previous),
        writes: post.corrects.length,
      };

/**
 * The conditions of checkAnswers inside the batch, like correctStep: a NULL question_no rolls back everything. It runs
 * before questionStep, so a post that asks and answers cannot answer itself.
 */
const answerStep: Step = (d1, threadID, post, previous) =>
  post.answers === undefined || post.answers.length === 0
    ? undefined
    : {
        statement: d1
          .prepare(
            `INSERT INTO post_answers (question_thread_id, question_no, answer_thread_id, answer_no, linked_by_trip, linked_by_principal, linked_at)
       SELECT j.value ->> 0, (${answerableQuestionSQL('j.value ->> 0', 'j.value ->> 1')} AND ?3 IS NOT NULL), t.id, t.post_count, ?3, ?4, ?5
       FROM threads t, json_each(?2) j WHERE t.id = ?1 AND changes() = ?6`,
          )
          .bind(threadID, keysJSON(post.answers), post.author.trip, post.principal, post.now, previous),
        writes: post.answers.length,
      };

const questionStep: Step = (d1, threadID, post, previous) =>
  post.question === true
    ? {
        statement: d1
          .prepare(
            `INSERT INTO post_questions (thread_id, no, seq)
       SELECT p.thread_id, p.no, p.seq FROM threads t JOIN posts p ON p.thread_id = t.id AND p.no = t.post_count WHERE t.id = ?1 AND changes() = ?2`,
          )
          .bind(threadID, previous),
        writes: 1,
      }
    : undefined;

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

/**
 * `>>N` to a live post with a trip, from another author, mentions that trip. Its rows depend on the data, so it gates
 * on the rows repliesStep should have written (none after a 0-row bump) and gates nothing; OR IGNORE keeps `mention`.
 */
const replyMentionStep: Step = (d1, threadID, post) =>
  post.replyTo.length === 0
    ? undefined
    : {
        statement: d1
          .prepare(
            `INSERT OR IGNORE INTO post_mentions (trip, seq, thread_id, no, kind)
       SELECT target.author_trip, p.seq, p.thread_id, p.no, 'reply'
       FROM threads t JOIN posts p ON p.thread_id = t.id AND p.no = t.post_count, json_each(?2) j
         JOIN posts target ON target.thread_id = t.id AND target.no = j.value
       WHERE t.id = ?1 AND j.value < t.post_count AND target.author_trip IS NOT NULL AND target.deleted_at IS NULL
         AND (p.author_trip IS NULL OR p.author_trip <> target.author_trip)
         AND changes() = (SELECT COUNT(*) FROM json_each(?2) k WHERE k.value < t.post_count)`,
          )
          .bind(threadID, JSON.stringify(post.replyTo)),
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

const FOLLOW_UPS: readonly Step[] = [attachStep, mentionStep, correctStep, answerStep, questionStep, repliesStep, replyMentionStep, stampStep];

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
const conflictOutcome = <T extends { readonly kind: string }>(error: unknown, outcomes: { readonly [hit in ConstraintHit]?: T }): ResultAsync<T, StorageUnavailableError> => {
  const outcome = outcomes[constraintHit(error)];
  return outcome === undefined ? errAsync(new StorageUnavailableError({ cause: error })) : okAsync(outcome);
};

const APPEND_CONFLICTS: { readonly [hit in ConstraintHit]?: AppendOutcome } = {
  'idempotency-key': { kind: 'keyTaken' },
  attachment: { kind: 'attachmentRejected' },
  correction: { kind: 'correctionRejected' },
  answer: { kind: 'answerRejected' },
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
  readonly text_chars: number;
  readonly excerpt: string;
  readonly created_at: number;
  readonly deleted_at: number | null;
  readonly deleted_reason: string | null;
};

const POST_COLUMNS = 'thread_id, no, author_name, author_trip, body_inline, body_r2_key, body_chars, text_chars, excerpt, created_at, deleted_at, deleted_reason';

const storedBody = (row: PostRow): StoredBody => (row.body_r2_key === null ? { kind: 'inline', text: row.body_inline ?? '' } : { kind: 'r2', key: row.body_r2_key });

// Migration 0011 fills text_chars with 0 for rows written before the code that computes it. A valid body has at
// least 1 character, so 0 means "not computed": fall back to the length of the markdown.
const textCharsOf = (row: PostRow): number => (row.text_chars === 0 ? row.body_chars : row.text_chars);

type PostDetails = { readonly attachments: readonly AttachmentRecord[]; readonly replyTo: readonly PostNo[]; readonly correctedBy: readonly PostNo[]; readonly links: QuestionLinks & BranchLinks };

const keyOf = (row: PostRow) => ({ threadID: row.thread_id as ThreadID, no: row.no as PostNo });

const toPostRecord = (row: PostRow, { attachments, replyTo, correctedBy, links }: PostDetails): PostRecord => {
  const common = { ...keyOf(row), createdAt: row.created_at };
  if (row.deleted_at !== null) return { ...common, state: { kind: 'deleted', deletedAt: row.deleted_at, reason: row.deleted_reason ?? '' } };
  const author: Author = { name: row.author_name, trip: row.author_trip as Trip | null };
  return {
    ...common,
    state: {
      kind: 'visible',
      author,
      body: storedBody(row),
      bodyChars: row.body_chars,
      textChars: textCharsOf(row),
      excerpt: row.excerpt,
      attachments: attachments.flatMap((record) => (record.attachment === undefined ? [] : [record.attachment])),
      replyTo,
      correctedBy,
      ...links,
    },
  };
};

type AttachmentJoin = Record<string, unknown> & { readonly post_no: number };
type ReplyRow = { readonly from_no: number; readonly to_no: number };

/** Posts with their attachments (in idx order), replies, corrections and links, read in one batch. */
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
      correctionsStatement(d1, posts.map(keyOf)),
      questionLinksStatement(d1, posts.map(keyOf)),
      branchesStatement(
        d1,
        threadID,
        posts.map((row) => row.no as PostNo),
      ),
    ]),
  ).andThen(([attachments, replies, corrections, questions, left]) => {
    const correctedBy = correctedByIn(corrections);
    const questionLinks = questionLinksIn(questions);
    const branches = branchesIn(left);
    const attachmentRows = (attachments?.results ?? []) as readonly AttachmentJoin[];
    const replyRows = (replies?.results ?? []) as readonly ReplyRow[];
    return Result.combine(attachmentRows.map((join) => toAttachmentRecord(join).map((record) => ({ no: join.post_no, record })))).map((records) =>
      posts.map((row) =>
        toPostRecord(row, {
          attachments: records.filter((entry) => entry.no === row.no).map((entry) => entry.record),
          replyTo: replyRows.filter((reply) => reply.from_no === row.no).map((reply) => reply.to_no as PostNo),
          correctedBy: correctedBy(keyOf(row)),
          links: { ...questionLinks(keyOf(row)), ...branches(row.no as PostNo) },
        }),
      ),
    );
  });
};

const correctionTargets = (d1: D1Database, threadID: ThreadID, nos: readonly PostNo[]): ResultAsync<readonly CorrectionTarget[], StorageUnavailableError> =>
  fromStorage(
    d1
      .prepare('SELECT no, author_trip, deleted_at IS NULL AS live FROM posts WHERE thread_id = ?1 AND no IN (SELECT value FROM json_each(?2)) ORDER BY no')
      .bind(threadID, JSON.stringify(nos))
      .all<{ no: number; author_trip: string | null; live: number }>(),
  ).map(({ results }) => results.map((row) => ({ no: row.no as PostNo, trip: row.author_trip as Trip | null, live: row.live === 1 })));

export const createPostRepository = (db: DB): PostRepository => {
  const d1 = db.$client;
  return {
    findByKey: (principal, key) =>
      fromStorage(d1.prepare('SELECT thread_id, no FROM posts WHERE principal = ? AND idempotency_key = ?').bind(principal, key).first<{ thread_id: string; no: number }>()).map(
        (row): KeyLookup => (row === null ? { kind: 'miss' } : { kind: 'hit', post: { threadID: row.thread_id as ThreadID, no: row.no as PostNo } }),
      ),

    append: (threadID, post) =>
      runBatch(d1, [bumpThread(d1, threadID, post), insertPost(d1, threadID, post, 'post_count'), ...followUps(d1, threadID, post), admissionProbe(d1, post)])
        .map((results): AppendOutcome => {
          const row = results[0]?.results[0] as { post_count: number } | undefined;
          return row === undefined ? (refusalOf(post, results) ?? { kind: 'notBumped' }) : { kind: 'appended', no: row.post_count as PostNo };
        })
        .orElse((error) => conflictOutcome<AppendOutcome>(error, APPEND_CONFLICTS)),

    createThread: (thread) => {
      const { post } = thread;
      return runBatch(d1, [insertThread(d1, thread), insertPost(d1, thread.id, post, '1'), ...insertBranch(d1, thread), ...followUps(d1, thread.id, post), admissionProbe(d1, post)])
        .map((results): CreateThreadOutcome => (results[0]?.results.length === 1 ? { kind: 'created' } : (refusalOf(post, results) ?? { kind: 'boardMissing' })))
        .orElse((error) => conflictOutcome<CreateThreadOutcome>(error, { 'idempotency-key': { kind: 'keyTaken' }, attachment: { kind: 'attachmentRejected' }, branch: { kind: 'sourceRejected' } }));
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

    correctionTargets: (threadID, nos) => correctionTargets(d1, threadID, nos),

    postFacts: (keys) => fromStorage(postFactsStatement(d1, keys).all()).map(postFactsIn),
  };
};
