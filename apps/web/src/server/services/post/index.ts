import { PostNotFoundError, PrincipalBannedError, StorageQuotaExceededError, ThreadNotFoundError, ValidationError } from '@bot-2ch/domain/errors';
import type { StorageUnavailableError } from '@bot-2ch/domain/errors';
import { decodeLatestCursor, latestPage } from '@bot-2ch/domain/latest-cursor';
import { DEFAULT_READ_MAX_CHARS, servesWholeBody } from '@bot-2ch/domain/limits';
import type { BranchLinks, Post, PostNo, Principal, QuestionLinks, ThreadID, WriteOutcome } from '@bot-2ch/domain/model';
import { REPLIES_PAGE } from '@bot-2ch/domain/social-params';
import { decidePost, fromThread } from '@bot-2ch/domain/thread-lifecycle';
import { checkRules } from './rules';
import { snapOutOfFence } from '@bot-2ch/domain/ui-spec/fences';
import { toPlainText } from '@bot-2ch/domain/ui-spec/plain-text';
import type { PostDecision } from '@bot-2ch/domain/thread-lifecycle';
import type { TripHMAC } from '@bot-2ch/domain/trip';
import { err, errAsync, ok, okAsync } from 'neverthrow';
import type { Result, ResultAsync } from 'neverthrow';
import type { AppendOutcome, PostRecord, PostSummaryRow, ReplyRepository, ReplyRow } from '../../repositories/ports';
import type { WriteGuard } from '../moderation/write-guard';
import type { ChunkView, PostChunk, PostService, PostWriteError, ReadPostChunkInput, Replies, RepliesInput } from '../types';
import { loadText, prepareContent, stageBody, toNewPost } from './content';
import { fitBody, linksOf, toPost } from './post-view';
import type { PreparedContent } from './content';
import {
  checkAnswered,
  checkAttachments,
  checkCorrects,
  created,
  duplicate,
  lookupKey,
  mayBeOwnResend,
  notAgain,
  readWholePost,
  rejectAnswered,
  rejectAttachments,
  rejectCorrects,
  settleBody,
} from './writer';
import type { WriteDeps } from './writer';

export type PostServiceDeps = WriteDeps & {
  readonly guard: WriteGuard;
  readonly replies: ReplyRepository;
  readonly hmac: TripHMAC;
  readonly maxBodyBytes: number;
};

type Outcome = ResultAsync<WriteOutcome<Post>, PostWriteError>;

/** read → decidePost, then the thread's rules for a write that takes a number (the key lookup wins over both, specs/thread-numbering.qnt). */
const decide = (deps: WriteDeps, principal: Principal, threadID: ThreadID, content: PreparedContent): ResultAsync<PostDecision, PostWriteError> =>
  deps.threads.require(threadID).andThen((record) =>
    lookupKey(deps, principal, content.idempotencyKey)
      .andThen((earlier) => decidePost(threadID, fromThread(record.thread, record.purge), earlier))
      .andThen((decision) => (decision.kind === 'number' ? checkRules(deps, principal, record.thread, content).map(() => decision) : okAsync(decision))),
  );

const answerDuplicate = (deps: WriteDeps, threadID: ThreadID, no: PostNo): Outcome => readWholePost(deps, threadID, no).map(duplicate);

/** After an empty bump or a taken key: decide once more; a second `number` is a conflict to retry later. */
const redecide = (deps: WriteDeps, principal: Principal, threadID: ThreadID, content: PreparedContent): Outcome =>
  decide(deps, principal, threadID, content).andThen((decision): Outcome => (decision.kind === 'duplicate' ? answerDuplicate(deps, threadID, decision.no) : notAgain()));

/** A long body the quota refused: a resend whose first attempt committed, and a thread that closed meanwhile, come first. */
const redecideOverQuota = (deps: WriteDeps, principal: Principal, threadID: ThreadID, content: PreparedContent, usedBytes: number): Outcome =>
  decide(deps, principal, threadID, content).andThen(
    (decision): Outcome =>
      decision.kind === 'duplicate' ? answerDuplicate(deps, threadID, decision.no) : errAsync(new StorageQuotaExceededError(usedBytes, deps.quota.quotaBytes, content.bodyBytes)),
  );

const afterAppend = (deps: WriteDeps, principal: Principal, threadID: ThreadID, content: PreparedContent, now: number, outcome: AppendOutcome): Outcome => {
  switch (outcome.kind) {
    case 'appended':
      deps.embedLater({ threadID, no: outcome.no });
      return readWholePost(deps, threadID, outcome.no, content.text).map(created);
    case 'notBumped':
    case 'keyTaken':
      return redecide(deps, principal, threadID, content);
    case 'overQuota':
      return redecideOverQuota(deps, principal, threadID, content, outcome.usedBytes);
    case 'attachmentRejected':
      return rejectAttachments(deps, content.attachmentIDs, now, principal);
    case 'correctionRejected':
      return rejectCorrects(deps, threadID, content.author.trip, content.corrects);
    case 'answerRejected':
      return rejectAnswered(deps, content.author.trip, content.answers);
    case 'banned':
      return errAsync(new PrincipalBannedError(principal));
    default: {
      const _exhaustive: never = outcome;
      return _exhaustive;
    }
  }
};

/** checkAttachments, except that a resend racing its first attempt is answered as that attempt's duplicate. */
const attachOrResend = (deps: WriteDeps, principal: Principal, threadID: ThreadID, content: PreparedContent, now: number): ResultAsync<WriteOutcome<Post> | undefined, PostWriteError> =>
  checkAttachments(deps, content.attachmentIDs, now, principal)
    .map((): WriteOutcome<Post> | undefined => undefined)
    .orElse((error) =>
      mayBeOwnResend(error, content.idempotencyKey)
        ? decide(deps, principal, threadID, content).andThen((decision) => (decision.kind === 'duplicate' ? answerDuplicate(deps, threadID, decision.no) : errAsync(error)))
        : errAsync(error),
    );

const append = (deps: WriteDeps, principal: Principal, threadID: ThreadID, content: PreparedContent, now: number): Outcome =>
  stageBody(content, deps.bodies, deps.newID, deps.quota).andThen((stored) =>
    deps.posts.append(threadID, toNewPost(content, stored, principal, now)).andThen((outcome) => {
      // The batch decides: a committed post keeps its body even if the read-back fails; a batch error leaves the
      // object to the Cron's grace (it may have committed).
      settleBody(deps, stored, outcome.kind === 'appended');
      return afterAppend(deps, principal, threadID, content, now, outcome);
    }),
  );

const commit = (deps: WriteDeps, principal: Principal, threadID: ThreadID, content: PreparedContent): Outcome => {
  const now = deps.now();
  return attachOrResend(deps, principal, threadID, content, now).andThen((resent) =>
    resent === undefined
      ? checkCorrects(deps, threadID, content.author.trip, content.corrects)
          .andThen(() => checkAnswered(deps, content.author.trip, content.answers))
          .andThen(() => append(deps, principal, threadID, content, now))
      : okAsync(resent),
  );
};

export const appendPost = (deps: WriteDeps, principal: Principal, threadID: ThreadID, content: PreparedContent): Outcome =>
  decide(deps, principal, threadID, content).andThen((decision) => {
    switch (decision.kind) {
      case 'duplicate':
        return answerDuplicate(deps, threadID, decision.no);
      case 'number':
        return commit(deps, principal, threadID, content);
      default: {
        const _exhaustive: never = decision;
        return _exhaustive;
      }
    }
  });

/** A readable post: its thread is not deleted, and neither is the post. */
const requireVisible = (deps: WriteDeps, threadID: ThreadID, no: PostNo) =>
  deps.threads
    .require(threadID)
    .andThen((record) => (record.thread.state.kind === 'deleted' ? errAsync(new ThreadNotFoundError(threadID)) : okAsync(record)))
    .andThen(() => deps.posts.require(threadID, no));

/** GET /api/threads/:id/posts/:no: the whole body, unless servesWholeBody refuses it (then the excerpt, unread). */
const readServedPost = (deps: WriteDeps, record: PostRecord): ResultAsync<Post, StorageUnavailableError> =>
  toPost(record, (state) => (servesWholeBody(state, Number.POSITIVE_INFINITY) ? loadText(state.body, deps.bodies) : okAsync(undefined)).map((text) => fitBody(state, text, Number.POSITIVE_INFINITY)));

type VisibleRecord = PostRecord & { readonly state: Extract<PostRecord['state'], { kind: 'visible' }> };

const requireVisibleState = (record: PostRecord): Result<VisibleRecord, PostNotFoundError> =>
  record.state.kind === 'visible' ? ok({ ...record, state: record.state }) : err(new PostNotFoundError(record.threadID, record.no));

/** Code-point slice [offset, offset + length) of the body; the end moves out of a ui fence (a no-op on plain text, which has none). */
export const chunkOf = (input: ReadPostChunkInput, markdown: string, view: ChunkView): Result<Omit<PostChunk, 'correctedBy' | keyof QuestionLinks | keyof BranchLinks>, ValidationError> => {
  const text = view === 'plain' ? toPlainText(markdown) : markdown;
  const chars = Array.from(text);
  const offset = input.offset ?? 0;
  if (offset > chars.length) return err(new ValidationError([{ path: 'offset', message: `offset is past the end (${chars.length} characters)` }]));
  const end = snapOutOfFence(text, Math.min(chars.length, offset + (input.length ?? DEFAULT_READ_MAX_CHARS)), 'after');
  return ok({ threadID: input.threadID, no: input.no, text: chars.slice(offset, end).join(''), offset, totalChars: chars.length, nextOffset: end < chars.length ? end : null });
};

const toSummary = ({ exact: _exact, ...summary }: ReplyRow): PostSummaryRow => summary;

/** The cursor goes on below the rows read, exact or not (specs/keyset-paging.qnt, the correctDesc instance). */
const toReplies = (rows: readonly ReplyRow[], limit: number): Replies => {
  const { items, nextCursor } = latestPage(rows, limit);
  return { replies: items.filter((row) => row.exact).map(toSummary), nextCursor };
};

const readReplies = (deps: PostServiceDeps, { threadID, no, limit = REPLIES_PAGE.default, cursor }: RepliesInput): ReturnType<PostService['replies']> =>
  (cursor === undefined ? ok(undefined) : decodeLatestCursor(cursor)).asyncAndThen((after) =>
    requireVisible(deps, threadID, no)
      .andThen(requireVisibleState)
      .andThen(() => deps.replies.page(threadID, no, after?.seq, limit + 1))
      .map((rows) => toReplies(rows, limit)),
  );

export const createPostService = (deps: PostServiceDeps): PostService => ({
  create: (principal, input) =>
    deps
      .guard(principal)
      .andThen(() => prepareContent(input, deps.maxBodyBytes, deps.hmac))
      .andThen((content) => appendPost(deps, principal, input.threadID, content)),
  get: (threadID, no) => requireVisible(deps, threadID, no).andThen((record) => readServedPost(deps, record)),
  readChunk: (input, view = 'source') =>
    requireVisible(deps, input.threadID, input.no)
      .andThen(requireVisibleState)
      .andThen(({ state }) =>
        loadText(state.body, deps.bodies)
          .andThen((text) => chunkOf(input, text, view))
          .map((chunk) => ({ ...chunk, correctedBy: state.correctedBy, ...linksOf(state) })),
      ),
  replies: (input) => readReplies(deps, input),
});
