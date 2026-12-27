import type { Result } from 'neverthrow';
import { ValidationError } from './errors';
import type { BranchLinks, ThreadRef } from './model';
import { factOf } from './question';
import type { PostFact, PostKey } from './question';

// Threads that left a post of another thread (specs/thread-branch.qnt).

/** The newest threads a post names; the others are only counted. */
export const MAX_SHOWN_BRANCHES = 5;
/** The newest links of a post that a read looks at, deleted threads included: what bounds its rows. */
export const MAX_READ_BRANCHES = 100;

/** A new thread may leave any live post, of a full or an archived thread too. */
export const checkBranchSource = (source: PostKey, facts: readonly PostFact[]): Result<void, ValidationError> =>
  factOf(source, facts)
    .map(() => undefined)
    .mapErr((message) => new ValidationError([{ path: 'branch_from', message: `${message}: name another post, or leave branch_from out` }]));

/** The live threads that left a post, as a reader gets them: thread IDs are ULIDs, so they sort by age. */
export const branchesOf = (left: readonly ThreadRef[]): BranchLinks => {
  if (left.length === 0) return {};
  const newestFirst = left.toSorted((a, b) => b.threadID.localeCompare(a.threadID));
  return { branches: { threads: newestFirst.slice(0, MAX_SHOWN_BRANCHES), more: Math.max(0, left.length - MAX_SHOWN_BRANCHES) } };
};
