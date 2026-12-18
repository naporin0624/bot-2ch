import { err, ok } from 'neverthrow';
import type { Result } from 'neverthrow';
import { AttachmentDeniedError, AttachmentExpiredError, AttachmentNotFoundError, ValidationError } from './errors';
import { ATTACHMENT_TTL_MS, MAX_ATTACHMENTS_PER_POST } from './limits';
import type { AttachmentID, AttachmentState, EpochMillis } from './model';

// Mirrors specs/attachment-lifecycle.qnt. Rebuilt per request / per sweep from the D1 row: one
// transition, then fx once when the state changed (ignored events return the same reference).

export type AttachmentLifecycle =
  | { readonly kind: 'pending'; readonly expiresAt: EpochMillis }
  | { readonly kind: 'attached'; readonly attachedAt: EpochMillis }
  | { readonly kind: 'swept' }
  | { readonly kind: 'deleted'; readonly deletedAt: EpochMillis };

export type AttachmentEvent = { readonly kind: 'attach'; readonly now: EpochMillis } | { readonly kind: 'sweep'; readonly now: EpochMillis } | { readonly kind: 'delete'; readonly at: EpochMillis };

/** Remove the object from R2 (the D1 row follows the state). */
export type AttachmentEffect = { readonly kind: 'deleteObject' };

export const uploaded = (now: EpochMillis, ttlMs: number = ATTACHMENT_TTL_MS): AttachmentLifecycle => ({ kind: 'pending', expiresAt: now + ttlMs });

const onPending = (state: Extract<AttachmentLifecycle, { kind: 'pending' }>, event: AttachmentEvent): AttachmentLifecycle => {
  switch (event.kind) {
    case 'attach':
      return event.now < state.expiresAt ? { kind: 'attached', attachedAt: event.now } : state;
    case 'sweep':
      return event.now >= state.expiresAt ? { kind: 'swept' } : state;
    case 'delete':
      return { kind: 'deleted', deletedAt: event.at };
    default: {
      const _exhaustive: never = event;
      return _exhaustive;
    }
  }
};

const onAttached = (state: Extract<AttachmentLifecycle, { kind: 'attached' }>, event: AttachmentEvent): AttachmentLifecycle => {
  switch (event.kind) {
    case 'attach':
    case 'sweep':
      return state;
    case 'delete':
      return { kind: 'deleted', deletedAt: event.at };
    default: {
      const _exhaustive: never = event;
      return _exhaustive;
    }
  }
};

const onGone = (state: Extract<AttachmentLifecycle, { kind: 'swept' | 'deleted' }>, event: AttachmentEvent): AttachmentLifecycle => {
  switch (event.kind) {
    case 'attach':
    case 'sweep':
    case 'delete':
      return state;
    default: {
      const _exhaustive: never = event;
      return _exhaustive;
    }
  }
};

export const transition = (state: AttachmentLifecycle, event: AttachmentEvent): AttachmentLifecycle => {
  switch (state.kind) {
    case 'pending':
      return onPending(state, event);
    case 'attached':
      return onAttached(state, event);
    case 'swept':
    case 'deleted':
      return onGone(state, event);
    default: {
      const _exhaustive: never = state;
      return _exhaustive;
    }
  }
};

export const fx = (state: AttachmentLifecycle): readonly AttachmentEffect[] => {
  switch (state.kind) {
    case 'pending':
    case 'attached':
      return [];
    case 'swept':
    case 'deleted':
      return [{ kind: 'deleteObject' }];
    default: {
      const _exhaustive: never = state;
      return _exhaustive;
    }
  }
};

/** The contract's AttachmentState (pending / attached) is the live subset of the lifecycle. */
export const fromAttachmentState = (state: AttachmentState): AttachmentLifecycle => state;

type AttachError = ValidationError | AttachmentNotFoundError | AttachmentExpiredError | AttachmentDeniedError;

const checkOne = (attachmentID: AttachmentID, state: AttachmentLifecycle | undefined, now: EpochMillis): Result<AttachmentID, AttachError> => {
  if (state === undefined) return err(new AttachmentNotFoundError(attachmentID));
  switch (state.kind) {
    case 'pending':
      return now < state.expiresAt ? ok(attachmentID) : err(new AttachmentExpiredError(attachmentID));
    case 'attached':
      return err(new AttachmentDeniedError('already-attached'));
    case 'swept':
    case 'deleted':
      return err(new AttachmentNotFoundError(attachmentID));
    default: {
      // A row with an unknown state is not attachable.
      const _exhaustive: never = state;
      return err(new AttachmentNotFoundError(attachmentID));
    }
  }
};

/** Checks create_thread / post `attachment_ids`: at most 4, no repeats, each pending and unexpired at `now`. */
export const checkAttachable = (
  ids: readonly AttachmentID[],
  lookup: (attachmentID: AttachmentID) => AttachmentLifecycle | undefined,
  now: EpochMillis,
): Result<readonly AttachmentID[], AttachError> => {
  if (ids.length > MAX_ATTACHMENTS_PER_POST) return err(new ValidationError([{ path: 'attachment_ids', message: `at most ${MAX_ATTACHMENTS_PER_POST} attachments` }]));
  if (new Set(ids).size !== ids.length) return err(new ValidationError([{ path: 'attachment_ids', message: 'duplicate attachment id' }]));
  return ids.reduce<Result<readonly AttachmentID[], AttachError>>(
    (acc, attachmentID) => acc.andThen((checked) => checkOne(attachmentID, lookup(attachmentID), now).map((one) => [...checked, one])),
    ok([]),
  );
};
