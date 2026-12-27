import type { PostNo, ThreadID } from '@bot-2ch/domain/model';
import { fragment } from './sql';
import type { Fragment } from './sql';

// The links an outline is made of. Both ends have to be live; CROSS JOIN keeps the lookups on the primary key of posts.

/** The two posts of the link `l` as target and source. */
const ends = (to: string, from: string): string =>
  `CROSS JOIN posts target ON target.thread_id = l.thread_id AND target.no = l.${to} AND target.deleted_at IS NULL
  CROSS JOIN posts source ON source.thread_id = l.thread_id AND source.no = l.${from} AND source.deleted_at IS NULL`;

export const threadCorrectionsSQL = (threadID: ThreadID): Fragment =>
  fragment(`SELECT l.to_no, l.from_no FROM post_corrections l ${ends('to_no', 'from_no')} WHERE l.thread_id = ? ORDER BY l.to_no, l.from_no`, threadID);

/** Replies by a known author to their own post are left out; without a trip nobody can tell. */
export const threadRepliedSQL = (threadID: ThreadID): Fragment =>
  fragment(
    `SELECT l.to_no, COUNT(*) AS replies FROM post_replies l ${ends('to_no', 'from_no')}
  WHERE l.thread_id = ? AND (source.author_trip IS NULL OR source.author_trip IS NOT target.author_trip) GROUP BY l.to_no ORDER BY l.to_no`,
    threadID,
  );

export const postStartsSQL = (threadID: ThreadID, nos: readonly PostNo[], chars: number): Fragment =>
  fragment(
    `SELECT p.no, p.author_name, p.author_trip, p.created_at, substr(p.excerpt, 1, ?) AS excerpt
  FROM json_each(?) k CROSS JOIN posts p ON p.thread_id = ? AND p.no = k.value WHERE p.deleted_at IS NULL ORDER BY p.no`,
    chars,
    JSON.stringify(nos),
    threadID,
  );
