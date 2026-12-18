import { PostNotFoundError, ThreadNotFoundError, ValidationError } from '@bot-2ch/domain/errors';
import { DEFAULT_READ_MAX_CHARS } from '@bot-2ch/domain/limits';
import type { Post, PostNo, Principal, ThreadID, WriteOutcome } from '@bot-2ch/domain/model';
import { decidePost, fromThread } from '@bot-2ch/domain/thread-lifecycle';
import type { PostDecision } from '@bot-2ch/domain/thread-lifecycle';
import type { TripHMAC } from '@bot-2ch/domain/trip';
import { err, errAsync, ok, okAsync } from 'neverthrow';
import type { Result, ResultAsync } from 'neverthrow';
import type { AppendOutcome, PostRecord, StoredBody } from '../../repositories/ports';
import type { WriteGuard } from '../moderation/write-guard';
import type { PostChunk, PostService, PostWriteError, ReadPostChunkInput } from '../types';
import { loadText, prepareContent, stageBody, toNewPost } from './content';
import type { PreparedContent } from './content';
import { checkAttachments, created, duplicate, lookupKey, mayBeOwnResend, notAgain, readWholePost, rejectAttachments, settleBody } from './writer';
import type { WriteDeps } from './writer';

export type PostServiceDeps = WriteDeps & {
  readonly guard: WriteGuard;
  readonly hmac: TripHMAC;
  readonly maxBodyBytes: number;
};

type Outcome = ResultAsync<WriteOutcome<Post>, PostWriteError>;

/** read → decidePost (the key lookup wins over the cap, specs/thread-numbering.qnt). */
const decide = (deps: WriteDeps, principal: Principal, threadID: ThreadID, content: PreparedContent): ResultAsync<PostDecision, PostWriteError> =>
  deps.threads.require(threadID).andThen((record) => lookupKey(deps, principal, content.idempotencyKey).andThen((earlier) => decidePost(threadID, fromThread(record.thread, record.purge), earlier)));

const answerDuplicate = (deps: WriteDeps, threadID: ThreadID, no: PostNo): Outcome => readWholePost(deps, threadID, no).map(duplicate);

/** After an empty bump or a taken key: decide once more; a second `number` is a conflict to retry later. */
const redecide = (deps: WriteDeps, principal: Principal, threadID: ThreadID, content: PreparedContent): Outcome =>
  decide(deps, principal, threadID, content).andThen((decision): Outcome => (decision.kind === 'duplicate' ? answerDuplicate(deps, threadID, decision.no) : notAgain()));

const afterAppend = (deps: WriteDeps, principal: Principal, threadID: ThreadID, content: PreparedContent, now: number, outcome: AppendOutcome): Outcome => {
  switch (outcome.kind) {
    case 'appended':
      return readWholePost(deps, threadID, outcome.no, content.text).map(created);
    case 'notBumped':
    case 'keyTaken':
      return redecide(deps, principal, threadID, content);
    case 'attachmentRejected':
      return rejectAttachments(deps, content.attachmentIDs, now, principal);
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
  stageBody(content, deps.bodies, deps.newID).andThen((stored: StoredBody) =>
    deps.posts.append(threadID, toNewPost(content, stored, principal, now)).andThen((outcome) => {
      // The batch decides: a committed post keeps its body even if the read-back fails; a batch error leaves the
      // object to the Cron's grace (it may have committed).
      settleBody(deps, stored, outcome.kind === 'appended');
      return afterAppend(deps, principal, threadID, content, now, outcome);
    }),
  );

const commit = (deps: WriteDeps, principal: Principal, threadID: ThreadID, content: PreparedContent): Outcome => {
  const now = deps.now();
  return attachOrResend(deps, principal, threadID, content, now).andThen((resent) => (resent === undefined ? append(deps, principal, threadID, content, now) : okAsync(resent)));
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

type VisibleRecord = PostRecord & { readonly state: Extract<PostRecord['state'], { kind: 'visible' }> };

const requireVisibleState = (record: PostRecord): Result<VisibleRecord, PostNotFoundError> =>
  record.state.kind === 'visible' ? ok({ ...record, state: record.state }) : err(new PostNotFoundError(record.threadID, record.no));

/** Code-point slice [offset, offset + length) of the whole body. */
export const chunkOf = (input: ReadPostChunkInput, text: string): Result<PostChunk, ValidationError> => {
  const chars = Array.from(text);
  const offset = input.offset ?? 0;
  if (offset > chars.length) return err(new ValidationError([{ path: 'offset', message: `offset is past the end (${chars.length} characters)` }]));
  const end = Math.min(chars.length, offset + (input.length ?? DEFAULT_READ_MAX_CHARS));
  return ok({ threadID: input.threadID, no: input.no, text: chars.slice(offset, end).join(''), offset, totalChars: chars.length, nextOffset: end < chars.length ? end : null });
};

export const createPostService = (deps: PostServiceDeps): PostService => ({
  create: (principal, input) =>
    deps
      .guard(principal)
      .andThen(() => prepareContent(input, deps.maxBodyBytes, deps.hmac))
      .andThen((content) => appendPost(deps, principal, input.threadID, content)),
  get: (threadID, no) => requireVisible(deps, threadID, no).andThen((record) => readWholePost(deps, record.threadID, record.no)),
  readChunk: (input) =>
    requireVisible(deps, input.threadID, input.no)
      .andThen(requireVisibleState)
      .andThen((record) => loadText(record.state.body, deps.bodies))
      .andThen((text) => chunkOf(input, text)),
});
