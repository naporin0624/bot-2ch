import { PostNotFoundError, ThreadNotFoundError, ValidationError } from '@bot-2ch/domain/errors';
import type { StorageUnavailableError } from '@bot-2ch/domain/errors';
import type { BoardSlug, EpochMillis, PostNo, ThreadID } from '@bot-2ch/domain/model';
import { transition as threadTransition } from '@bot-2ch/domain/thread-lifecycle';
import { errAsync, okAsync } from 'neverthrow';
import type { ResultAsync } from 'neverthrow';
import type { BoardRepository, ThreadRecord, ThreadRepository } from '../../repositories/ports';
import type { ModerationService } from '../types';
import { dispatchAttachment, lifecycleOf, runThreadFx, sequence } from './purge';
import type { PurgeDeps } from './purge';
import type { AdminGuard } from './write-guard';

export type ModerationServiceDeps = PurgeDeps & {
  readonly boards: BoardRepository;
  readonly threads: ThreadRepository;
  readonly admin: AdminGuard;
  /** Principals that cannot be banned (ADMIN_PRINCIPALS). */
  readonly admins: ReadonlySet<string>;
  readonly now: () => EpochMillis;
  /** ctx.waitUntil: the R2 work of a delete runs after the response; the Cron finishes what fails. */
  readonly defer: (promise: Promise<unknown>) => void;
};

type Storage<T> = ResultAsync<T, StorageUnavailableError>;

/** Runs work after the response, logging what fails (the marks stay 'requested' for the Cron). */
const later = (deps: ModerationServiceDeps, label: string, work: ResultAsync<void, Error>): void => {
  deps.defer(
    work.match(
      () => undefined,
      (error) => console.error(`[moderation] ${label} failed; the Cron retries`, error),
    ),
  );
};

const requireLiveThread = (deps: ModerationServiceDeps, threadID: ThreadID): ResultAsync<ThreadRecord, ThreadNotFoundError | StorageUnavailableError> =>
  deps.threads.require(threadID).andThen((record) => (record.thread.state.kind === 'deleted' ? errAsync(new ThreadNotFoundError(threadID)) : okAsync(record)));

/** The attachments of a deleted post go through attachment-lifecycle `delete`. */
const purgePost = (deps: ModerationServiceDeps, threadID: ThreadID, no: PostNo, now: EpochMillis): Storage<void> =>
  deps.attachments.ofPost(threadID, no).andThen((attachments) => sequence(attachments, (attachment) => dispatchAttachment(deps, attachment, { kind: 'delete', at: now }, now)));

/** thread-lifecycle `delete` for a row the moderation UPDATE just marked; its fx runs after the response. */
const afterThreadDeleted = (deps: ModerationServiceDeps, record: ThreadRecord, now: EpochMillis): void => {
  const state = threadTransition(lifecycleOf(record), { kind: 'delete', at: now });
  later(deps, `purge of thread ${record.thread.id}`, runThreadFx(deps, record, state, now));
};

/** The board room's open pages pull the board again; a lost signal is recovered by their periodic pull. */
const notifyBoardDeleted = (deps: ModerationServiceDeps, board: BoardSlug): void => {
  deps.defer(
    deps.realtime.notify({ kind: 'boardDeleted', board }).match(
      () => undefined,
      (error) => console.error('[moderation] boardDeleted signal failed', board, error),
    ),
  );
};

/** Threads of a deleted board: each one's row is read again and purged after the response. */
const afterBoardDeleted = (deps: ModerationServiceDeps, board: BoardSlug, threadIDs: readonly ThreadID[], now: EpochMillis): void => {
  notifyBoardDeleted(deps, board);
  for (const threadID of threadIDs) {
    later(
      deps,
      `purge of thread ${threadID}`,
      deps.threads.require(threadID).andThen((record) => runThreadFx(deps, record, lifecycleOf(record), now)),
    );
  }
};

export const createModerationService = (deps: ModerationServiceDeps): ModerationService => ({
  deletePost: (admin, { threadID, no, reason }) =>
    deps
      .admin(admin, 'delete_post')
      .asyncAndThen(() => requireLiveThread(deps, threadID))
      .andThen(() => {
        const now = deps.now();
        return deps.moderation
          .deletePost(threadID, no, reason, now)
          .andThen((deleted) => (deleted ? okAsync(now) : errAsync(new PostNotFoundError(threadID, no))))
          .map((at) => later(deps, `purge of post ${threadID}/${no}`, purgePost(deps, threadID, no, at)));
      }),
  deleteThread: (admin, { threadID, reason }) =>
    deps
      .admin(admin, 'delete_thread')
      .asyncAndThen(() => requireLiveThread(deps, threadID))
      .andThen((record) => {
        const now = deps.now();
        return deps.moderation
          .deleteThread(threadID, reason, now)
          .andThen((deleted) => (deleted ? okAsync(undefined) : errAsync(new ThreadNotFoundError(threadID))))
          .map(() => afterThreadDeleted(deps, record, now));
      }),
  deleteBoard: (admin, { board, reason }) =>
    deps
      .admin(admin, 'delete_board')
      .asyncAndThen(() => deps.boards.require(board))
      .andThen(() => {
        const now = deps.now();
        return deps.moderation.deleteBoard(board, reason, now).map((threadIDs) => afterBoardDeleted(deps, board, threadIDs, now));
      }),
  banPrincipal: (admin, { principal, reason }) =>
    deps
      .admin(admin, 'ban_principal')
      .asyncAndThen(() => (deps.admins.has(principal) ? errAsync(new ValidationError([{ path: 'principal', message: 'an admin cannot be banned' }])) : okAsync(undefined)))
      .andThen(() => deps.moderation.ban(principal, reason, admin, deps.now())),
  isAdmin: (principal) => deps.admins.has(principal),
});
