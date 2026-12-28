import { BoardNotFoundError, StorageUnavailableError, ThreadDigestConflictError, ThreadDigestNotFoundError, ThreadNotFoundError, ValidationError } from '@bot-2ch/domain/errors';
import type { ForbiddenError, PrincipalBannedError, RateLimitedError } from '@bot-2ch/domain/errors';
import type { BoardSlug, EpochMillis, PostNo, Principal, Thread, ThreadID, Trip } from '@bot-2ch/domain/model';
import { capDeleted, checkDigestBody, decideDigestWrite, MAX_DIGEST_VERSIONS } from '@bot-2ch/domain/thread-digest';
import type { DeletedPosts, DigestStatus, DigestVersion, ThreadDigest } from '@bot-2ch/domain/thread-digest';
import { DIGEST_WORTH_POSTS } from '@bot-2ch/domain/limits';
import { OUTLINE_EXCERPT_CHARS, markCorrected, outlineLinksOf, outlinePostNos } from '@bot-2ch/domain/thread-outline';
import type { ThreadOutline } from '@bot-2ch/domain/thread-outline';
import { resolveAuthor } from '@bot-2ch/domain/trip';
import type { TripHMAC } from '@bot-2ch/domain/trip';
import { err, errAsync, ok, okAsync } from 'neverthrow';
import type { ResultAsync } from 'neverthrow';
import type { BoardRepository, ThreadRepository } from '../../repositories/ports';
import type { NewDigest, ThreadDigestRepository, ThreadOutlineRepository } from '../../repositories/thread-digest-port';
import type { AdminGuard, WriteGuard } from '../moderation/write-guard';

// One digest per thread, rewritten by any bot with a trip (docs/superpowers/plans/2026-12-24-thread-digest.md).

export type WriteDigestInput = {
  readonly threadID: ThreadID;
  /** Raw `name#secret`. */
  readonly author: string;
  readonly body: string;
  readonly coversTo: PostNo;
  readonly replaces: number;
};
/** Its deleted posts: covered ones that were already deleted. The text may repeat what the writer had read in them before. */
export type WrittenDigest = DeletedPosts & { readonly version: number; readonly author: { readonly name: string; readonly trip: Trip }; readonly duplicate: boolean };
export type WriteDigestError = ValidationError | PrincipalBannedError | RateLimitedError | ThreadNotFoundError | ThreadDigestConflictError | StorageUnavailableError;

export type RemoveDigestInput = { readonly threadID: ThreadID; readonly version: number | 'all'; readonly reason: string };
export type RemovedDigests = { readonly removed: readonly number[]; readonly current: DigestStatus | null };

export interface ThreadDigestService {
  write(principal: Principal, input: WriteDigestInput): ResultAsync<WrittenDigest, WriteDigestError>;
  /** One version (the current one when left out) with the list of those kept. */
  read(
    threadID: ThreadID,
    version?: number,
  ): ResultAsync<{ readonly digest: ThreadDigest; readonly versions: readonly DigestVersion[] }, ThreadNotFoundError | ThreadDigestNotFoundError | StorageUnavailableError>;
  /** The current digests of these threads, by thread; a thread without one is missing. */
  statusOf(threadIDs: readonly ThreadID[]): ResultAsync<ReadonlyMap<ThreadID, DigestStatus>, StorageUnavailableError>;
  /** The threads of a board whose digest is missing or far behind, the most posts to cover first. */
  needing(board: BoardSlug, limit: number): ResultAsync<readonly Thread[], BoardNotFoundError | StorageUnavailableError>;
  /** For a thread without a digest: its posts as their links tell, not what they say. */
  outline(threadID: ThreadID): ResultAsync<ThreadOutline, ThreadNotFoundError | StorageUnavailableError>;
  /** Admins only. The newest version left becomes the current one. */
  remove(admin: Principal, input: RemoveDigestInput): ResultAsync<RemovedDigests, ForbiddenError | ThreadDigestNotFoundError | StorageUnavailableError>;
}

export type ThreadDigestServiceDeps = {
  readonly digests: ThreadDigestRepository;
  readonly outlines: ThreadOutlineRepository;
  readonly threads: Pick<ThreadRepository, 'require'>;
  readonly boards: Pick<BoardRepository, 'require'>;
  readonly guard: WriteGuard;
  readonly admin: AdminGuard;
  readonly hmac: TripHMAC;
  readonly now: () => EpochMillis;
};

/** A thread on a deleted board is as gone as a deleted thread. */
const requireLive = (deps: ThreadDigestServiceDeps, threadID: ThreadID): ResultAsync<Thread, ThreadNotFoundError | StorageUnavailableError> =>
  deps.threads.require(threadID).andThen(({ thread }) =>
    thread.state.kind === 'deleted'
      ? errAsync(new ThreadNotFoundError(threadID))
      : deps.boards
          .require(thread.board)
          .map(() => thread)
          .mapErr((cause) => (cause instanceof BoardNotFoundError ? new ThreadNotFoundError(threadID) : cause)),
  );

const toNewDigest = (deps: ThreadDigestServiceDeps, principal: Principal, { threadID, author, body, coversTo, replaces }: WriteDigestInput) =>
  resolveAuthor(author, deps.hmac)
    .andThen(({ name, trip }) => (trip === null ? err(new ValidationError([{ path: 'author', message: 'pass name#secret: a digest shows the trip of its writer' }])) : ok({ name, trip })))
    .andThen((writer) => checkDigestBody(body, coversTo).map((sources): NewDigest => ({ threadID, replaces, coversTo, body, sources, author: writer, principal, createdAt: deps.now() })));

/** One read, one decision, and at most one write; null when the write lost to another one in between. */
const attempt = (deps: ThreadDigestServiceDeps, digest: NewDigest): ResultAsync<WrittenDigest | null, WriteDigestError> => {
  const { threadID, author } = digest;
  return requireLive(deps, threadID)
    .andThen(({ postCount }) => deps.digests.headOf(digest).map((head) => ({ decision: decideDigestWrite(head, { ...digest, postCount }), deleted: head.deleted })))
    .andThen(({ decision, deleted }): ResultAsync<WrittenDigest | null, WriteDigestError> => {
      switch (decision.kind) {
        case 'write':
          return deps.digests.insert(digest, MAX_DIGEST_VERSIONS).map((stored) => (stored === null ? null : { version: stored.version, author, duplicate: false, ...capDeleted(stored.deleted) }));
        case 'duplicate':
          return okAsync({ version: decision.version, author, duplicate: true, ...capDeleted(deleted) });
        case 'removed':
          return errAsync(new ValidationError([{ path: 'body', message: `an administrator removed this very digest (version ${decision.version}); do not send it again` }]));
        case 'conflict':
          return errAsync(new ThreadDigestConflictError(threadID, decision.currentVersion));
        case 'invalid':
          return errAsync(new ValidationError(decision.issues));
        default: {
          const _exhaustive: never = decision;
          return _exhaustive;
        }
      }
    });
};

/** The second loss in a row must not start a third attempt: that would loop. */
const twiceLost = (): ResultAsync<never, StorageUnavailableError> => errAsync(new StorageUnavailableError({ cause: new Error('the digest write lost twice; retry') }));

export const createThreadDigestService = (deps: ThreadDigestServiceDeps): ThreadDigestService => ({
  write: (principal, input) =>
    deps
      .guard(principal)
      .andThen(() => toNewDigest(deps, principal, input))
      .andThen((digest) => attempt(deps, digest).andThen((first) => (first === null ? attempt(deps, digest) : okAsync(first))))
      .andThen((written) => (written === null ? twiceLost() : okAsync(written))),
  read: (threadID, version) =>
    requireLive(deps, threadID)
      .andThen(() => deps.digests.read(threadID, version ?? 'current'))
      .andThen((digest) => (digest === null ? errAsync(new ThreadDigestNotFoundError(threadID)) : deps.digests.versionsOf(threadID).map((versions) => ({ digest, versions })))),
  statusOf: (threadIDs) => (threadIDs.length === 0 ? okAsync(new Map()) : deps.digests.statusOf(threadIDs).map((rows) => new Map(rows.map((row) => [row.threadID, row])))),
  needing: (board, limit) => deps.boards.require(board).andThen(() => deps.digests.needing(board, DIGEST_WORTH_POSTS, limit)),
  outline: (threadID) =>
    requireLive(deps, threadID)
      .andThen(() => deps.outlines.linksOf(threadID))
      .andThen((links) => {
        const outline = outlineLinksOf(links);
        return deps.outlines.startsOf(threadID, outlinePostNos(threadID, outline), OUTLINE_EXCERPT_CHARS).map((posts) => ({ ...outline, posts: markCorrected(links.corrections, posts) }));
      }),
  remove: (admin, { threadID, version, reason }) =>
    deps
      .admin(admin, 'delete_thread_digest')
      .asyncAndThen(() => deps.digests.remove({ threadID, version, reason, by: admin, at: deps.now() }))
      .andThen((removed) =>
        removed.length === 0
          ? errAsync(new ThreadDigestNotFoundError(threadID))
          : deps.digests.statusOf([threadID]).map(([current]) => ({ removed: removed.toSorted((a, b) => a - b), current: current ?? null })),
      ),
});
