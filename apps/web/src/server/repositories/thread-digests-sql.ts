import type { BoardSlug, ThreadID } from '@bot-2ch/domain/model';
import type { DigestRemoval, NewDigest } from './thread-digest-port';
import { THREAD_LIST_COLUMNS } from './rows';
import { fragment } from './sql';
import type { Fragment } from './sql';

// Each write is one statement that checks what it relies on, so two bots writing at once cannot both win (specs/thread-digest.qnt).

/** The version number of the current digest of the thread `threadID` names; 0 when it has none. */
const currentVersion = (threadID: string): string => `(SELECT COALESCE(MAX(version), 0) FROM thread_digests WHERE thread_id = ${threadID} AND deleted_at IS NULL)`;

/** The linked posts of the row `w` that are not live. */
const MISSING = 'json_each(w.source_nos) s WHERE NOT EXISTS (SELECT 1 FROM posts p WHERE p.thread_id = w.thread_id AND p.no = s.value AND p.deleted_at IS NULL)';

/** The covered posts of the row `w` that are deleted, as JSON. */
const DELETED = '(SELECT json_group_array(p.no) FROM posts p WHERE p.thread_id = w.thread_id AND p.no <= w.covers_to_no AND p.deleted_at IS NOT NULL) AS deleted';

/** The same request handled before: the version it replaces makes it one of a kind. */
const SAME_REQUEST =
  'd.thread_id = w.thread_id AND d.replaces = w.replaces AND d.covers_to_no = w.covers_to_no AND d.body = w.body AND d.author_name = w.author_name AND d.author_trip = w.author_trip';

const requested = (digest: NewDigest, sql: string): Fragment =>
  fragment(
    `WITH w AS (SELECT ? AS thread_id, ? AS replaces, ? AS covers_to_no, ? AS body, ? AS source_nos, ? AS author_name, ? AS author_trip, ? AS principal, ? AS created_at) ${sql}`,
    digest.threadID,
    digest.replaces,
    digest.coversTo,
    digest.body,
    JSON.stringify(digest.sources),
    digest.author.name,
    digest.author.trip,
    digest.principal,
    digest.createdAt,
  );

export const digestHeadSQL = (digest: NewDigest): Fragment =>
  requested(
    digest,
    `SELECT ${currentVersion('w.thread_id')} AS current_version, d.version AS known_version, d.deleted_at AS known_deleted_at,
      (SELECT json_group_array(s.value) FROM ${MISSING}) AS missing,
      ${DELETED}
    FROM w LEFT JOIN thread_digests d ON ${SAME_REQUEST}`,
  );

export const insertDigestSQL = (digest: NewDigest): Fragment =>
  requested(
    digest,
    `INSERT INTO thread_digests (thread_id, version, replaces, body, covers_to_no, source_nos, author_name, author_trip, principal, created_at)
    SELECT w.thread_id, (SELECT COALESCE(MAX(version), 0) + 1 FROM thread_digests WHERE thread_id = w.thread_id), w.replaces, w.body, w.covers_to_no, w.source_nos, w.author_name, w.author_trip, w.principal, w.created_at
    FROM w JOIN threads t ON t.id = w.thread_id JOIN boards b ON b.slug = t.board_slug
    WHERE t.deleted_at IS NULL AND b.deleted_at IS NULL AND w.covers_to_no <= t.post_count AND w.replaces = ${currentVersion('w.thread_id')}
      AND NOT EXISTS (SELECT 1 FROM ${MISSING}) AND NOT EXISTS (SELECT 1 FROM thread_digests d WHERE ${SAME_REQUEST})
    RETURNING version`,
  );

/** Read in the batch of the insert: a deletion that committed later has a time no earlier than the digest's, so reads flag it. */
export const deletedPostsSQL = (digest: NewDigest): Fragment => requested(digest, `SELECT ${DELETED} FROM w`);

/**
 * Leaves at most `cap` readable versions: the writer's own go first, so one identity that keeps rewriting pushes out its
 * own history. The newest and the one it replaced stay. A removed version is a moderation record: neither counted nor dropped.
 */
export const pruneDigestsSQL = ({ threadID, replaces, principal }: Pick<NewDigest, 'threadID' | 'replaces' | 'principal'>, cap: number): Fragment =>
  fragment(
    `DELETE FROM thread_digests WHERE thread_id = ? AND version IN (
      SELECT version FROM thread_digests WHERE thread_id = ? AND version <> ? AND version <> (SELECT MAX(version) FROM thread_digests WHERE thread_id = ?)
        AND deleted_at IS NULL
      ORDER BY principal <> ?, version
      LIMIT MAX(0, (SELECT COUNT(*) FROM thread_digests WHERE thread_id = ? AND deleted_at IS NULL) - ?))`,
    threadID,
    threadID,
    replaces,
    threadID,
    principal,
    threadID,
    cap,
  );

/** Worked out on every read. A deletion takes no earlier time than the digests stored before it, so it is not missed. */
const STATUS_COLUMNS = `d.thread_id, d.version, d.covers_to_no, t.post_count - d.covers_to_no AS behind, d.author_name, d.author_trip, d.created_at,
  (SELECT json_group_array(p.no) FROM posts p WHERE p.thread_id = d.thread_id AND p.no <= d.covers_to_no AND p.deleted_at IS NOT NULL
    AND (p.deleted_at >= d.created_at OR p.no IN (SELECT value FROM json_each(d.source_nos)))) AS deleted_nos`;
const LIVE_THREAD = 'JOIN threads t ON t.id = d.thread_id AND t.deleted_at IS NULL JOIN boards b ON b.slug = t.board_slug AND b.deleted_at IS NULL';

export const digestStatusSQL = (threadIDs: readonly ThreadID[]): Fragment =>
  fragment(`SELECT ${STATUS_COLUMNS} FROM json_each(?) k CROSS JOIN thread_digests d ON d.thread_id = k.value AND d.version = ${currentVersion('k.value')} ${LIVE_THREAD}`, JSON.stringify(threadIDs));

/** The last post the current digest of the thread t covers, 0 without one. */
const COVERED = 'COALESCE((SELECT d.covers_to_no FROM thread_digests d WHERE d.thread_id = t.id AND d.deleted_at IS NULL ORDER BY d.version DESC LIMIT 1), 0)';

/** The live threads of a live board with `least` or more posts after what their digest covers, the most first. One
 * whose posts are all deleted is left out: a digest has to link a live post. */
export const threadsNeedingDigestSQL = (board: BoardSlug, least: number, limit: number): Fragment =>
  fragment(
    `SELECT ${THREAD_LIST_COLUMNS}, t.post_count - ${COVERED} AS uncovered FROM threads t JOIN boards b ON b.slug = t.board_slug
    WHERE t.board_slug = ? AND t.deleted_at IS NULL AND b.deleted_at IS NULL AND uncovered >= ?
      AND EXISTS (SELECT 1 FROM posts p WHERE p.thread_id = t.id AND p.deleted_at IS NULL) ORDER BY uncovered DESC, t.id LIMIT ?`,
    board,
    least,
    limit,
  );

export const readDigestSQL = (threadID: ThreadID, version: number | 'current'): Fragment => {
  const select = `SELECT ${STATUS_COLUMNS}, d.body FROM thread_digests d ${LIVE_THREAD} WHERE d.thread_id = ? AND d.deleted_at IS NULL`;
  return version === 'current' ? fragment(`${select} ORDER BY d.version DESC LIMIT 1`, threadID) : fragment(`${select} AND d.version = ?`, threadID, version);
};

export const removeDigestsSQL = ({ threadID, version, reason, by, at }: DigestRemoval): Fragment => {
  const update = 'UPDATE thread_digests SET deleted_at = ?, deleted_reason = ?, deleted_by = ? WHERE thread_id = ? AND deleted_at IS NULL';
  return version === 'all' ? fragment(`${update} RETURNING version`, at, reason, by, threadID) : fragment(`${update} AND version = ? RETURNING version`, at, reason, by, threadID, version);
};
