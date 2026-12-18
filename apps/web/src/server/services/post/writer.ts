import { checkAttachable } from '@bot-2ch/domain/attachment-lifecycle';
import { AttachmentDeniedError, StorageUnavailableError } from '@bot-2ch/domain/errors';
import type { AttachmentExpiredError, AttachmentNotFoundError, ValidationError } from '@bot-2ch/domain/errors';
import type { AttachmentID, EpochMillis, IdempotencyKey, Post, PostBody, PostNo, Principal, ThreadID, WriteOutcome } from '@bot-2ch/domain/model';
import type { EarlierPost } from '@bot-2ch/domain/thread-lifecycle';
import { errAsync, okAsync } from 'neverthrow';
import type { ResultAsync } from 'neverthrow';
import type { AttachmentRepository, BodyStore, PostRepository, StoredBody, ThreadRepository } from '../../repositories/ports';
import { fx, transition } from './body-object';
import type { BodyObject } from './body-object';
import { loadText } from './content';
import { toPost } from './post-view';

export type WriteDeps = {
  readonly threads: ThreadRepository;
  readonly posts: PostRepository;
  readonly attachments: AttachmentRepository;
  readonly bodies: BodyStore;
  readonly newID: () => string;
  readonly now: () => EpochMillis;
  /** ctx.waitUntil: work after the response (the compensating DELETE of an orphaned body). */
  readonly defer: (promise: Promise<unknown>) => void;
};

export type AttachError = ValidationError | AttachmentNotFoundError | AttachmentExpiredError | AttachmentDeniedError;

/** checkAttachable over the rows as they are now; no ids, no read. */
export const checkAttachments = (deps: WriteDeps, ids: readonly AttachmentID[], now: EpochMillis, principal: Principal): ResultAsync<void, AttachError | StorageUnavailableError> => {
  if (ids.length === 0) return okAsync(undefined);
  return deps.attachments.lookup(ids).andThen((records) => {
    const lifecycles = new Map(records.map((record) => [record.id, record.lifecycle]));
    return checkAttachable(ids, (id) => lifecycles.get(id), now, principal).map(() => undefined);
  });
};

/**
 * A keyed resend that raced its own first attempt finds the attachments already attached (by that attempt).
 * Only then is it worth deciding again: the key may now answer the first attempt as a duplicate.
 */
export const mayBeOwnResend = (error: AttachError | StorageUnavailableError, key: IdempotencyKey | undefined): boolean =>
  key !== undefined && error instanceof AttachmentDeniedError && error.reason === 'already-attached';

/** The batch rolled back over an attachment: report why, or retry later if the rows look attachable again. */
export const rejectAttachments = <T>(deps: WriteDeps, ids: readonly AttachmentID[], now: EpochMillis, principal: Principal): ResultAsync<T, AttachError | StorageUnavailableError> =>
  checkAttachments(deps, ids, now, principal).andThen(() => errAsync(new StorageUnavailableError({ cause: new Error('attachments changed during the write') })));

/** The earlier post of (principal, key), if any. */
export const lookupKey = (deps: WriteDeps, principal: Principal, key: IdempotencyKey | undefined): ResultAsync<EarlierPost | undefined, StorageUnavailableError> => {
  if (key === undefined) return okAsync(undefined);
  return deps.posts.findByKey(principal, key).map((lookup) => {
    switch (lookup.kind) {
      case 'hit':
        return lookup.post;
      case 'miss':
        return undefined;
      default: {
        const _exhaustive: never = lookup;
        return _exhaustive;
      }
    }
  });
};

/** A post with its whole body; a row that vanished under us is a retryable storage error. */
export const readWholePost = (deps: WriteDeps, threadID: ThreadID, no: PostNo, text?: string): ResultAsync<Post, StorageUnavailableError> =>
  deps.posts
    .require(threadID, no)
    .mapErr((cause) => (cause instanceof StorageUnavailableError ? cause : new StorageUnavailableError({ cause })))
    .andThen((record) =>
      toPost(record, (state) => (text === undefined ? loadText(state.body, deps.bodies) : okAsync(text)).map((markdown): PostBody => ({ kind: 'full', markdown, chars: state.bodyChars }))),
    );

/** Drives body-object.ts for a staged body: a committed one stays, a failed one is deleted after the response. */
export const settleBody = (deps: WriteDeps, stored: StoredBody, committed: boolean): void => {
  if (stored.kind === 'inline') return;
  const state: BodyObject = transition({ kind: 'staged' }, committed ? { kind: 'committed' } : { kind: 'failed' });
  for (const effect of fx(state)) {
    switch (effect.kind) {
      case 'deleteObject':
        // A failed DELETE leaves an orphan for the Cron (fromListing after the grace).
        deps.defer(
          deps.bodies.delete(stored.key).match(
            () => undefined,
            (error) => console.error('[post] orphaned body delete failed', stored.key, error),
          ),
        );
        break;
      default: {
        const _exhaustive: never = effect.kind;
        return _exhaustive;
      }
    }
  }
};

/** The second decision after a rolled-back or empty batch must not say `number` again: that would loop. */
export const notAgain = <T>(): ResultAsync<T, StorageUnavailableError> => errAsync(new StorageUnavailableError({ cause: new Error('write conflicted twice; retry') }));

export const created = <T>(value: T): WriteOutcome<T> => ({ kind: 'created', value });
export const duplicate = <T>(value: T): WriteOutcome<T> => ({ kind: 'duplicate', value });
