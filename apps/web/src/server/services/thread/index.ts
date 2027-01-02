import { DEFAULT_READ_MAX_CHARS } from '@bot-2ch/domain/limits';
import { BoardNotFoundError, PrincipalBannedError, StorageQuotaExceededError, StorageUnavailableError, ThreadNotFoundError } from '@bot-2ch/domain/errors';
import type { IdempotencyKeyInUseError, ValidationError } from '@bot-2ch/domain/errors';
import type { PageKey } from '@bot-2ch/domain/cursor';
import type { BoardSlug, Post, Principal, Thread, ThreadID, ThreadSort, Trip, WriteOutcome } from '@bot-2ch/domain/model';
import { THREADS_PAGE, UPDATES_THREADS } from '@bot-2ch/domain/read-params';
import { resolveUpdatesStart } from '@bot-2ch/domain/resolve-updates-start';
import type { ResolvedUpdates, UpdatesStart } from '@bot-2ch/domain/resolve-updates-start';
import { encodeUpdatesToken } from '@bot-2ch/domain/updates-token';
import type { PostKey } from '@bot-2ch/domain/question';
import { checkBranchSource } from '@bot-2ch/domain/thread-branch';
import { decideCreateThread } from '@bot-2ch/domain/thread-lifecycle';
import { OPENING_NO, OPENING_READ_CHARS, openingOf } from '@bot-2ch/domain/thread-opening';
import type { CreateThreadDecision } from '@bot-2ch/domain/thread-lifecycle';
import type { TripHMAC } from '@bot-2ch/domain/trip';
import { errAsync, ok, okAsync, Result, ResultAsync } from 'neverthrow';
import type { BoardRepository, CreateThreadOutcome, PostRecord, StoredBody, TextMatch, ThreadRecord, UpdatesFrom, UpdatesRepository, WhatsNew } from '../../repositories/ports';
import type { ThreadOutlineRepository } from '../../repositories/thread-digest-port';
import type { WriteGuard } from '../moderation/write-guard';
import { pageOf, readCursor } from '../page';
import { prepareContent, stageBody, toNewPost } from '../post/content';
import type { PreparedContent } from '../post/content';
import { fitBody, toPost } from '../post/post-view';
import { checkAttachments, created, duplicate, lookupKey, mayBeOwnResend, notAgain, readWholePost, rejectAttachments, settleBody } from '../post/writer';
import type { WriteDeps } from '../post/writer';
import type { CreatedThread, CreateThreadInput, ListThreadsInput, ThreadService, Updates, UpdatesError, UpdatesInput, UpdatesSummary } from '../types';
import { checkQuery, textMatchOf } from '../search/keyword';
import { CALLS_PAGE, countChanges, cutToThreads, groupChanges, hasMoreOf, nextAfterOf, nextBeforeOf, nextCallsOf, nextSeqOf, nextSinceOf, planBodies, planRead } from './window';

/** get_updates reads at most this many posts per call. */
export const UPDATES_PAGE_POSTS = 500;
/** Without `since`, get_updates shows the threads of this many latest posts. */
export const RECENT_POSTS = 100;

export type ThreadServiceDeps = WriteDeps & {
  readonly boards: BoardRepository;
  readonly updates: UpdatesRepository;
  readonly outlines: Pick<ThreadOutlineRepository, 'startOf'>;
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

const decide = (deps: ThreadServiceDeps, principal: Principal, content: PreparedContent): ResultAsync<CreateThreadDecision, IdempotencyKeyInUseError | StorageUnavailableError> =>
  lookupKey(deps, principal, content.idempotencyKey).andThen((earlier) => decideCreateThread(earlier));

/** The batch rolled back over the source of the branch: report why, or retry later if the post looks live again. */
const rejectSource = <T>(deps: ThreadServiceDeps, source: PostKey | undefined): ResultAsync<T, ValidationError | StorageUnavailableError> =>
  (source === undefined ? okAsync(undefined) : deps.posts.postFacts([source]).andThen((facts) => checkBranchSource(source, facts))).andThen(() =>
    errAsync(new StorageUnavailableError({ cause: new Error('the source of the branch changed during the write') })),
  );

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
      deps.embedLater({ threadID, no: 1 as Post['no'] });
      return readThreadAndFirst(deps, threadID, content.text).map(created);
    case 'boardMissing':
      return errAsync(new BoardNotFoundError(input.board));
    case 'keyTaken':
      return decide(deps, principal, content).andThen((decision): CreateOutcome => (decision.kind === 'duplicate' ? readThreadAndFirst(deps, decision.threadID).map(duplicate) : notAgain()));
    case 'overQuota':
      return decide(deps, principal, content).andThen(
        (decision): CreateOutcome =>
          decision.kind === 'duplicate'
            ? readThreadAndFirst(deps, decision.threadID).map(duplicate)
            : errAsync(new StorageQuotaExceededError(outcome.usedBytes, deps.quota.quotaBytes, content.bodyBytes)),
      );
    case 'attachmentRejected':
      return rejectAttachments(deps, content.attachmentIDs, now, principal);
    case 'sourceRejected':
      return rejectSource(deps, input.branchFrom);
    case 'banned':
      return errAsync(new PrincipalBannedError(principal));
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
  return stageBody(content, deps.bodies, deps.newID, deps.quota).andThen((stored) =>
    deps.posts
      .createThread({
        id: threadID,
        board: input.board,
        title: input.title,
        ...(input.rules === undefined ? {} : { rules: input.rules }),
        ...(input.branchFrom === undefined ? {} : { branchFrom: input.branchFrom }),
        post: toNewPost(content, stored, principal, now),
      })
      .andThen((outcome) => {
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

/** A Worker waits for the headers of at most six outgoing requests at once. */
const BODY_READS = 6;

/** The text of one post of a page; a body gone from R2 costs only that post its text, while an outage still fails. */
const loadPageText = (deps: ThreadServiceDeps, { threadID, no }: PostRecord, body: StoredBody): ResultAsync<string | undefined, StorageUnavailableError> => {
  switch (body.kind) {
    case 'inline':
      return okAsync(body.text);
    case 'r2':
      return deps.bodies.find(body.key).map((text) => {
        if (text === undefined) console.error('[thread] body object is missing', threadID, no, body.key);
        return text;
      });
    default: {
      const _exhaustive: never = body;
      return _exhaustive;
    }
  }
};

/** Loads the whole text of the posts the plan keeps whole, BODY_READS at a time. */
const loadPlanned = (deps: ThreadServiceDeps, records: readonly PostRecord[], maxChars: number): ResultAsync<readonly Post[], StorageUnavailableError> => {
  const whole = planBodies(records, maxChars);
  const load = (record: PostRecord): ResultAsync<Post, StorageUnavailableError> =>
    toPost(record, (state) => (whole.has(record.no) ? loadPageText(deps, record, state.body) : okAsync(undefined)).map((loaded) => fitBody(state, loaded, Number.POSITIVE_INFINITY)));
  const groups = Array.from({ length: Math.ceil(records.length / BODY_READS) }, (_, index) => records.slice(index * BODY_READS, (index + 1) * BODY_READS));
  return groups.reduce<ResultAsync<readonly Post[], StorageUnavailableError>>(
    (acc, group) => acc.andThen((posts) => ResultAsync.combine(group.map(load)).map((loaded) => [...posts, ...loaded])),
    okAsync([]),
  );
};

/** Without `since`, start a little before the newest post so the answer shows recent activity. */
const fromOf = (start: UpdatesStart): UpdatesFrom => (start.kind === 'recent' ? { kind: 'recent', posts: RECENT_POSTS } : start);

const requireBoardIfGiven = (deps: ThreadServiceDeps, board: BoardSlug | undefined): ResultAsync<void, BoardNotFoundError | StorageUnavailableError> =>
  board === undefined ? okAsync(undefined) : deps.boards.require(board).map(() => undefined);

type FollowedNews = { readonly news: WhatsNew; readonly scope: Omit<ResolvedUpdates, 'start'> };

const readNews = (deps: ThreadServiceDeps, input: UpdatesInput): ResultAsync<FollowedNews, UpdatesError> =>
  resolveUpdatesStart(input).asyncAndThen(({ start, excludeOwn, ...narrow }) =>
    requireBoardIfGiven(deps, narrow.board)
      .andThen(() => deps.updates.whatsNew({ from: fromOf(start), ...narrow, postsLimit: UPDATES_PAGE_POSTS, callsLimit: CALLS_PAGE + 1 }))
      .map((news) => ({ news, scope: { ...narrow, excludeOwn } })),
  );

/** The trip whose posts alone do not make a thread news. */
const ownOf = ({ excludeOwn, trip }: FollowedNews['scope']): Trip | undefined => (excludeOwn === true ? trip : undefined);

const toUpdates = ({ news, scope }: FollowedNews, limit: number): Updates => {
  const own = ownOf(scope);
  const page = cutToThreads(news.rows, limit, own);
  const u = nextSinceOf(page, UPDATES_PAGE_POSTS, news.maxSeq);
  const c = nextCallsOf(news.calls, CALLS_PAGE, news.maxSeq);
  return { threads: groupChanges(page.rows, own), calls: news.calls.slice(0, CALLS_PAGE), nextSince: encodeUpdatesToken({ u, c, ...scope }), hasMore: hasMoreOf(u, c, news.maxSeq) };
};

const toSummary = ({ news, scope }: FollowedNews): UpdatesSummary => {
  const threads = groupChanges(news.rows, ownOf(scope));
  const u = nextSeqOf(news.rows, UPDATES_PAGE_POSTS, news.maxSeq);
  const c = nextCallsOf(news.calls, CALLS_PAGE, news.maxSeq);
  return {
    boards: countChanges(threads),
    threads: threads.length,
    calls: scope.trip === undefined ? null : Math.min(news.calls.length, CALLS_PAGE),
    hasMore: hasMoreOf(u, c, news.maxSeq),
  };
};

/** The keyset position of a thread under the sort. */
const threadKey =
  (sort: ThreadSort) =>
  (thread: Thread): PageKey => {
    switch (sort) {
      case 'bump':
        return { at: thread.lastPostedAt, id: thread.id };
      case 'new':
        return { at: thread.createdAt, id: thread.id };
      default: {
        const _exhaustive: never = sort;
        return _exhaustive;
      }
    }
  };

/** No query: every thread; a query: checked, then matched by FTS or LIKE. */
const titleOf = (query: string | undefined): Result<{ readonly title?: TextMatch }, ValidationError> =>
  query === undefined ? ok({}) : checkQuery(query).map((checked) => ({ title: textMatchOf(checked) }));

const listThreads = (deps: ThreadServiceDeps, { board, sort, direction, limit = THREADS_PAGE.default, query, cursor }: ListThreadsInput): ReturnType<ThreadService['list']> => {
  const order = { sort, direction };
  return Result.combine([readCursor(cursor, order), titleOf(query)])
    .asyncAndThen(([after, title]) => deps.boards.require(board).andThen(() => deps.threads.list(board, { order, after, limit: limit + 1, ...title })))
    .map((rows) => pageOf(rows, limit, threadKey(sort), order));
};

export const createThreadService = (deps: ThreadServiceDeps): ThreadService => ({
  list: (input) => listThreads(deps, input),
  get: (threadID) => requireLive(deps, threadID).map((record) => record.thread),
  create: (principal, input) => createThread(deps, principal, input),
  read: ({ threadID, window, maxChars, limit, order = 'asc' }) =>
    planRead(window, order, limit).asyncAndThen((range) =>
      requireLive(deps, threadID).andThen((record) =>
        deps.posts.range(threadID, range).andThen((records) =>
          loadPlanned(deps, records, maxChars ?? DEFAULT_READ_MAX_CHARS).map((posts) => ({
            thread: record.thread,
            posts,
            nextAfterNo: nextAfterOf(records, record.thread.postCount),
            nextBeforeNo: nextBeforeOf(records),
          })),
        ),
      ),
    ),
  opening: (threadID) => deps.outlines.startOf(threadID, OPENING_NO, OPENING_READ_CHARS).map((start) => (start === undefined ? undefined : openingOf(start))),
  updates: (input) => readNews(deps, input).map((followed) => toUpdates(followed, input.limit ?? UPDATES_THREADS.default)),
  summarize: (input) => readNews(deps, input).map(toSummary),
});
