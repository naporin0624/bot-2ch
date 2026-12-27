import type { BoardSlug, BranchLinks, PostNo, Thread, ThreadID, ThreadRef } from '@bot-2ch/domain/model';
import type { PostKey } from '@bot-2ch/domain/question';
import { branchesOf } from '@bot-2ch/domain/thread-branch';
import { prepare } from './d1';
import { branchesSQL } from './thread-branches-sql';

type BranchRow = { readonly thread_id: string; readonly no: number; readonly branches: string };
type LeftThread = readonly [id: string, board: string, title: string];
type SourcePost = readonly [threadID: string, no: number, board: string, title: string];

export const branchesStatement = (d1: D1Database, posts: readonly PostKey[]): D1PreparedStatement => {
  const { sql, binds } = branchesSQL(posts);
  return prepare(d1, sql, binds);
};

const toThreadRef = ([id, board, title]: LeftThread): ThreadRef => ({ threadID: id as ThreadID, board: board as BoardSlug, title });

/** Reads what branchesStatement returned: nothing for a post that no live thread left. */
export const branchesIn =
  (result: D1Result | undefined) =>
  ({ threadID, no }: PostKey): BranchLinks => {
    const row = ((result?.results ?? []) as readonly BranchRow[]).find((candidate) => candidate.thread_id === threadID && candidate.no === no);
    return branchesOf(row === undefined ? [] : (JSON.parse(row.branches) as readonly LeftThread[]).map(toThreadRef));
  };

/** Reads the column of branchedFromSQL. */
export const branchedFromIn = (stored: string | null | undefined): Pick<Thread, 'branchedFrom'> => {
  if (stored === null || stored === undefined) return {};
  const [threadID, no, board, title] = JSON.parse(stored) as SourcePost;
  return { branchedFrom: { threadID: threadID as ThreadID, no: no as PostNo, board: board as BoardSlug, title } };
};
