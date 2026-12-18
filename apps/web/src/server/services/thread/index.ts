import { BoardNotFoundError, StorageUnavailableError, ThreadNotFoundError } from '@bot-2ch/domain/errors';
import type { ValidationError } from '@bot-2ch/domain/errors';
import { decodeUpdatesCursor, encodeUpdatesCursor } from '@bot-2ch/domain/cursor';
import type { BoardSlug, Post, Principal, Thread, ThreadID, UpdatesCursor, WriteOutcome } from '@bot-2ch/domain/model';
import { decideCreateThread } from '@bot-2ch/domain/thread-lifecycle';
import type { CreateThreadDecision } from '@bot-2ch/domain/thread-lifecycle';
import type { TripHMAC } from '@bot-2ch/domain/trip';
import { errAsync, okAsync } from 'neverthrow';
import type { ResultAsync } from 'neverthrow';
import type { BoardRepository, Changes, CreateThreadOutcome, PostRecord, ThreadRecord, UpdatesRepository } from '../../repositories/ports';
import type { WriteGuard } from '../moderation/write-guard';
import { pageOf, readCursor } from '../page';
import { loadText, prepareContent, stageBody, toNewPost } from '../post/content';
import type { PreparedContent } from '../post/content';
import { fitBody, toPost } from '../post/post-view';
import { checkAttachments, created, duplicate, lookupKey, mayBeOwnResend, notAgain, readWholePost, rejectAttachments, settleBody } from '../post/writer';
import type { WriteDeps } from '../post/writer';
import type { CreatedThread, CreateThreadInput, ThreadService, Updates } from '../types';
import { groupChanges, nextAfterOf, nextSeqOf, planBodies, toRange } from './window';

export const THREAD_PAGE_SIZE = 50;
/** get_updates reads at most this many posts per call. */
export const UPDATES_PAGE_POSTS = 500;
/** Without `since`, get_updates shows the threads of this many latest posts. */
export const RECENT_POSTS = 100;

export type ThreadServiceDeps = WriteDeps & {
  readonly boards: BoardRepository;
  readonly updates: UpdatesRepository;
  readonly guard: WriteGuard;
  readonly hmac: TripHMAC;
  readonly maxBodyBytes: number;
};

type CreateOutcome = ReturnType<ThreadService['create']>;
type CreateError = Parameters<Parameters<CreateOutcome['orElse']>[0]>[0];

const requireLive = (deps: ThreadServiceDeps, threadID: ThreadID): ResultAsync<ThreadRecord, ThreadNotFoundError | StorageUnavailableError> =>
  deps.threads.require(threadID).andThen((record) => (record.thread.state.kind === 'deleted' ? errAsync(new ThreadNotFoundError(threadID)) : okAsync(record)));

/** The thread and its post 1; a row that vanished under us is a retryable storage error. */
const readThreadAndFirst = (deps: ThreadServiceDeps, threadID: ThreadID, text?: string): ResultAsync<CreatedThread, StorageUnavailableError> =>
  deps.threads
    .require(threadID)
    .mapErr((cause) => (cause instanceof StorageUnavailableError ? cause : new StorageUnavailableError({ cause })))
    .andThen((record) => readWholePost(deps, threadID, 1 as Post['no'], text).map((post) => ({ thread: record.thread, post })));

const decide = (deps: ThreadServiceDeps, principal: Principal, content: PreparedContent): ResultAsync<CreateThreadDecision, ValidationError | StorageUnavailableError> =>
  lookupKey(deps, principal, content.idempotencyKey).andThen((earlier) => decideCreateThread(earlier));

const afterCreate = (
  deps: ThreadServiceDeps,
  principal: Principal,
  threadID: ThreadID,
  input: CreateThreadInput,
  content: PreparedContent,
  now: number,
  outcome: CreateThreadOutcome,
): CreateOutcome => {
  switch (outcome.kind) {
    case 'created':
      return readThreadAndFirst(deps, threadID, content.text).map(created);
    case 'boardMissing':
      return errAsync(new BoardNotFoundError(input.board));
    case 'keyTaken':
      return decide(deps, principal, content).andThen((decision): CreateOutcome => (decision.kind === 'duplicate' ? readThreadAndFirst(deps, decision.threadID).map(duplicate) : notAgain()));
    case 'attachmentRejected':
      return rejectAttachments(deps, content.attachmentIDs, now, principal);
    default: {
      const _exhaustive: never = outcome;
      return _exhaustive;
    }
  }
};

/** checkAttachments, except that a resend racing its first attempt is answered as that attempt's duplicate. */
const attachOrResend = (deps: ThreadServiceDeps, principal: Principal, content: PreparedContent, now: number): ResultAsync<WriteOutcome<CreatedThread> | undefined, CreateError> =>
  checkAttachments(deps, content.attachmentIDs, now, principal)
    .map((): WriteOutcome<CreatedThread> | undefined => undefined)
    .orElse((error) =>
      mayBeOwnResend(error, content.idempotencyKey)
        ? decide(deps, principal, content).andThen((decision) => (decision.kind === 'duplicate' ? readThreadAndFirst(deps, decision.threadID).map(duplicate) : errAsync(error)))
        : errAsync(error),
    );

const insertThread = (deps: ThreadServiceDeps, principal: Principal, input: CreateThreadInput, content: PreparedContent, now: number): CreateOutcome => {
  const threadID = deps.newID() as ThreadID;
  return stageBody(content, deps.bodies, deps.newID).andThen((stored) =>
    deps.posts.createThread({ id: threadID, board: input.board, title: input.title, post: toNewPost(content, stored, principal, now) }).andThen((outcome) => {
      // As in post.create: the batch outcome decides the body object, not what happens after it.
      settleBody(deps, stored, outcome.kind === 'created');
      return afterCreate(deps, principal, threadID, input, content, now, outcome);
    }),
  );
};

const commitThread = (deps: ThreadServiceDeps, principal: Principal, input: CreateThreadInput, content: PreparedContent): CreateOutcome => {
  const now = deps.now();
  return attachOrResend(deps, principal, content, now).andThen((resent) => (resent === undefined ? insertThread(deps, principal, input, content, now) : okAsync(resent)));
};

const createThread = (deps: ThreadServiceDeps, principal: Principal, input: CreateThreadInput): CreateOutcome =>
  deps
    .guard(principal)
    .andThen(() => prepareContent(input, deps.maxBodyBytes, deps.hmac))
    .andThen((content) =>
      decide(deps, principal, content).andThen((decision): CreateOutcome => {
        switch (decision.kind) {
          case 'duplicate':
            return readThreadAndFirst(deps, decision.threadID).map(duplicate);
          case 'create':
            return commitThread(deps, principal, input, content);
          default: {
            const _exhaustive: never = decision;
            return _exhaustive;
          }
        }
      }),
    );

/** Loads the whole text of the posts the plan keeps whole, one at a time. */
const loadPlanned = (deps: ThreadServiceDeps, records: readonly PostRecord[], maxChars: number): ResultAsync<readonly Post[], StorageUnavailableError> => {
  const whole = planBodies(records, maxChars);
  return records.reduce<ResultAsync<readonly Post[], StorageUnavailableError>>(
    (acc, record) =>
      acc.andThen((posts) =>
        toPost(record, (state) => (whole.has(record.no) ? loadText(state.body, deps.bodies) : okAsync(undefined)).map((loaded) => fitBody(state, loaded, Number.POSITIVE_INFINITY))).map((post) => [
          ...posts,
          post,
        ]),
      ),
    okAsync([]),
  );
};

const readSince = (raw: UpdatesCursor | undefined, deps: ThreadServiceDeps, board: BoardSlug | undefined): ResultAsync<number, ValidationError | StorageUnavailableError> => {
  if (raw !== undefined) return decodeUpdatesCursor(raw).asyncAndThen((seq) => okAsync(seq));
  // No cursor: start a little before the newest post so the answer shows recent activity.
  return deps.updates.changesSince(Number.MAX_SAFE_INTEGER, board, 1).map((changes) => Math.max(0, changes.maxSeq - RECENT_POSTS));
};

const requireBoardIfGiven = (deps: ThreadServiceDeps, board: BoardSlug | undefined): ResultAsync<void, BoardNotFoundError | StorageUnavailableError> =>
  board === undefined ? okAsync(undefined) : deps.boards.require(board).map(() => undefined);

const toUpdates = (changes: Changes): Updates => ({
  threads: groupChanges(changes.rows),
  nextSince: encodeUpdatesCursor(nextSeqOf(changes.rows, UPDATES_PAGE_POSTS, changes.maxSeq)),
});

export const createThreadService = (deps: ThreadServiceDeps): ThreadService => ({
  list: ({ board, sort, cursor }) =>
    readCursor(cursor)
      .asyncAndThen((after) => deps.boards.require(board).andThen(() => deps.threads.list(board, sort, after, THREAD_PAGE_SIZE + 1)))
      .map((rows) => pageOf(rows, THREAD_PAGE_SIZE, (thread: Thread) => ({ at: sort === 'bump' ? thread.lastPostedAt : thread.createdAt, id: thread.id }))),
  get: (threadID) => requireLive(deps, threadID).map((record) => record.thread),
  create: (principal, input) => createThread(deps, principal, input),
  read: ({ threadID, window, maxChars, limit }) =>
    requireLive(deps, threadID).andThen((record) =>
      deps.posts
        .range(threadID, toRange(window, limit))
        .andThen((records) =>
          loadPlanned(deps, records, maxChars ?? Number.POSITIVE_INFINITY).map((posts) => ({ thread: record.thread, posts, nextAfterNo: nextAfterOf(records, record.thread.postCount) })),
        ),
    ),
  updates: ({ since, board }) =>
    requireBoardIfGiven(deps, board)
      .andThen(() => readSince(since, deps, board))
      .andThen((seq) => deps.updates.changesSince(seq, board, UPDATES_PAGE_POSTS))
      .map(toUpdates),
});
