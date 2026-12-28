import type { PostNo, ThreadID, Trip } from '@bot-2ch/domain/model';
import { capDeleted, MAX_DIGEST_VERSIONS } from '@bot-2ch/domain/thread-digest';
import type { DigestHead, DigestStatus, DigestVersion } from '@bot-2ch/domain/thread-digest';
import { fromStorage, prepare } from './d1';
import type { DB } from './d1';
import type { Fragment } from './sql';
import { toThread } from './rows';
import type { ThreadRow } from './rows';
import type { ThreadDigestRepository } from './thread-digest-port';
import { deletedPostsSQL, digestHeadSQL, digestStatusSQL, insertDigestSQL, pruneDigestsSQL, readDigestSQL, removeDigestsSQL, threadsNeedingDigestSQL } from './thread-digests-sql';

type VersionRow = { readonly version: number; readonly covers_to_no: PostNo; readonly author_name: string; readonly author_trip: Trip; readonly created_at: number };
type StatusRow = VersionRow & { readonly thread_id: ThreadID; readonly behind: number; readonly deleted_nos: string };
type HeadRow = { readonly current_version: number; readonly known_version: number | null; readonly known_deleted_at: number | null; readonly missing: string; readonly deleted: string };

const VERSIONS_SQL = `SELECT version, covers_to_no, author_name, author_trip, created_at FROM thread_digests
  WHERE thread_id = ? AND deleted_at IS NULL ORDER BY version DESC LIMIT ${MAX_DIGEST_VERSIONS}`;

const toNos = (json: string): readonly PostNo[] => (JSON.parse(json) as readonly PostNo[]).toSorted((a, b) => a - b);

const toVersion = (row: VersionRow): DigestVersion => ({ version: row.version, coversTo: row.covers_to_no, author: { name: row.author_name, trip: row.author_trip }, createdAt: row.created_at });

const toStatus = (row: StatusRow): DigestStatus => ({ threadID: row.thread_id, ...toVersion(row), behind: row.behind, ...capDeleted(toNos(row.deleted_nos)) });

const toHead = (row: HeadRow): DigestHead => ({
  currentVersion: row.current_version,
  known: row.known_version === null ? null : { version: row.known_version, removed: row.known_deleted_at !== null },
  missing: toNos(row.missing),
  deleted: toNos(row.deleted),
});

/** The head query starts from the request itself, so it always answers one row. */
const NO_HEAD: DigestHead = { currentVersion: 0, known: null, missing: [], deleted: [] };

export const createThreadDigestRepository = (db: DB): ThreadDigestRepository => {
  const d1 = db.$client;
  const statement = ({ sql, binds }: Fragment): D1PreparedStatement => prepare(d1, sql, binds);
  return {
    headOf: (digest) => fromStorage(statement(digestHeadSQL(digest)).first<HeadRow>()).map((row) => (row === null ? NO_HEAD : toHead(row))),
    insert: (digest, cap) =>
      fromStorage(d1.batch<unknown>([statement(insertDigestSQL(digest)), statement(pruneDigestsSQL(digest, cap)), statement(deletedPostsSQL(digest))])).map(([inserted, , read]) => {
        const [row] = (inserted?.results ?? []) as readonly { readonly version: number }[];
        const [posts] = (read?.results ?? []) as readonly Pick<HeadRow, 'deleted'>[];
        return row === undefined ? null : { version: row.version, deleted: toNos(posts?.deleted ?? '[]') };
      }),
    statusOf: (threadIDs) => fromStorage(statement(digestStatusSQL(threadIDs)).all<StatusRow>()).map(({ results }) => results.map(toStatus)),
    needing: (board, least, limit) => fromStorage(statement(threadsNeedingDigestSQL(board, least, limit)).all<ThreadRow>()).map(({ results }) => results.map(toThread)),
    read: (threadID, version) =>
      fromStorage(statement(readDigestSQL(threadID, version)).first<StatusRow & { readonly body: string }>()).map((row) => (row === null ? null : { ...toStatus(row), body: row.body })),
    versionsOf: (threadID) => fromStorage(d1.prepare(VERSIONS_SQL).bind(threadID).all<VersionRow>()).map(({ results }) => results.map(toVersion)),
    remove: (removal) => fromStorage(statement(removeDigestsSQL(removal)).all<{ readonly version: number }>()).map(({ results }) => results.map((row) => row.version)),
  };
};
