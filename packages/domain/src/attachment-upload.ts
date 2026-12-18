import { err, ok } from 'neverthrow';
import type { Result } from 'neverthrow';
import { AttachmentDeniedError, AttachmentExpiredError, AttachmentTooLargeError, UploadInProgressError } from './errors';
import type { AttachmentDenialReason, AttachmentID, EpochMillis } from './model';

// Mirrors specs/attachment-upload.qnt. One presigned multipart upload, rebuilt from its attachment_uploads row
// per request and per sweep: one transition, then fx once when the state changed. `completing` is a claim with a
// lease: a completer that died lets the next call claim again once the lease ran out, but only before the expiry.

/** A session must be completed within this time of upload_attachment({ size }); its part URLs expire with it. */
export const UPLOAD_SESSION_TTL_MS = 15 * 60 * 1000;
/** How long one complete_attachment_upload call owns the session; it gives up R2 work past this. */
export const COMPLETE_LEASE_MS = 2 * 60 * 1000;

export type UploadRejection = { readonly kind: 'tooLarge'; readonly bytes: number; readonly limitBytes: number } | { readonly kind: 'denied'; readonly reason: AttachmentDenialReason };

/** Whether the multipart upload and the object of a refused or expired session are gone yet. */
export type CleanupMark = 'requested' | 'done';

export type UploadSession =
  | { readonly kind: 'issued'; readonly expiresAt: EpochMillis }
  | { readonly kind: 'completing'; readonly since: EpochMillis; readonly expiresAt: EpochMillis }
  | { readonly kind: 'verified' }
  | { readonly kind: 'rejected'; readonly rejection: UploadRejection; readonly cleanup: CleanupMark }
  | { readonly kind: 'expired'; readonly cleanup: CleanupMark };

export type UploadEvent =
  | { readonly kind: 'claim'; readonly now: EpochMillis }
  /** The parts were not ready (or R2 failed): the bot may fix them and complete again. */
  | { readonly kind: 'released' }
  /** The stored object passed the checks; the attachments row is written in the same batch. */
  | { readonly kind: 'accepted' }
  | { readonly kind: 'rejected'; readonly rejection: UploadRejection }
  | { readonly kind: 'sweep'; readonly now: EpochMillis }
  | { readonly kind: 'cleaned' };

export type UploadEffect = { readonly kind: 'finish' } | { readonly kind: 'abortMultipart' } | { readonly kind: 'deleteObject' };

export const issued = (now: EpochMillis, ttlMs: number = UPLOAD_SESSION_TTL_MS): UploadSession => ({ kind: 'issued', expiresAt: now + ttlMs });

const onIssued = (state: Extract<UploadSession, { kind: 'issued' }>, event: UploadEvent): UploadSession => {
  switch (event.kind) {
    case 'claim':
      return event.now < state.expiresAt ? { kind: 'completing', since: event.now, expiresAt: state.expiresAt } : state;
    case 'sweep':
      return event.now >= state.expiresAt ? { kind: 'expired', cleanup: 'requested' } : state;
    case 'released':
    case 'accepted':
    case 'rejected':
    case 'cleaned':
      return state;
    default: {
      const _exhaustive: never = event;
      return _exhaustive;
    }
  }
};

const leaseRanOut = (since: EpochMillis, now: EpochMillis): boolean => now - since >= COMPLETE_LEASE_MS;

/** Like issued: no claim at or past the expiry, so a session settles by expiresAt + lease (file-object.qnt SESSION_SPAN). */
const canReclaim = (state: Extract<UploadSession, { kind: 'completing' }>, now: EpochMillis): boolean => now < state.expiresAt && leaseRanOut(state.since, now);

const onCompleting = (state: Extract<UploadSession, { kind: 'completing' }>, event: UploadEvent): UploadSession => {
  switch (event.kind) {
    case 'claim':
      return canReclaim(state, event.now) ? { ...state, since: event.now } : state;
    case 'released':
      return { kind: 'issued', expiresAt: state.expiresAt };
    case 'accepted':
      return { kind: 'verified' };
    case 'rejected':
      return { kind: 'rejected', rejection: event.rejection, cleanup: 'requested' };
    case 'sweep':
      return event.now >= state.expiresAt && leaseRanOut(state.since, event.now) ? { kind: 'expired', cleanup: 'requested' } : state;
    case 'cleaned':
      return state;
    default: {
      const _exhaustive: never = event;
      return _exhaustive;
    }
  }
};

const onSettled = (state: Extract<UploadSession, { kind: 'rejected' | 'expired' }>, event: UploadEvent): UploadSession => {
  switch (event.kind) {
    case 'cleaned':
      return state.cleanup === 'requested' ? { ...state, cleanup: 'done' } : state;
    case 'claim':
    case 'released':
    case 'accepted':
    case 'rejected':
    case 'sweep':
      return state;
    default: {
      const _exhaustive: never = event;
      return _exhaustive;
    }
  }
};

export const transition = (state: UploadSession, event: UploadEvent): UploadSession => {
  switch (state.kind) {
    case 'issued':
      return onIssued(state, event);
    case 'completing':
      return onCompleting(state, event);
    case 'verified':
      return state;
    case 'rejected':
    case 'expired':
      return onSettled(state, event);
    default: {
      const _exhaustive: never = state;
      return _exhaustive;
    }
  }
};

/** Abort first: a CompleteMultipartUpload that comes later then has nothing to complete. */
const CLEANUP: readonly UploadEffect[] = [{ kind: 'abortMultipart' }, { kind: 'deleteObject' }];

export const fx = (state: UploadSession): readonly UploadEffect[] => {
  switch (state.kind) {
    case 'completing':
      return [{ kind: 'finish' }];
    case 'rejected':
    case 'expired':
      return state.cleanup === 'requested' ? CLEANUP : [];
    case 'issued':
    case 'verified':
      return [];
    default: {
      const _exhaustive: never = state;
      return _exhaustive;
    }
  }
};

/** A completer past its lease must not call R2 any more: the session may have been claimed again or swept. */
export const finishDeadlinePassed = (since: EpochMillis, now: EpochMillis): boolean => leaseRanOut(since, now);

export const rejectionError = (rejection: UploadRejection): AttachmentTooLargeError | AttachmentDeniedError => {
  switch (rejection.kind) {
    case 'tooLarge':
      return new AttachmentTooLargeError(rejection.bytes, rejection.limitBytes);
    case 'denied':
      return new AttachmentDeniedError(rejection.reason);
    default: {
      const _exhaustive: never = rejection;
      return _exhaustive;
    }
  }
};

export type SettledError = AttachmentExpiredError | UploadInProgressError | AttachmentTooLargeError | AttachmentDeniedError;

/** The answer of a complete call that could not claim the session: the stored verdict, or why it cannot finish. */
export const settledAnswer = (state: UploadSession, attachmentID: AttachmentID): Result<'verified', SettledError> => {
  switch (state.kind) {
    case 'issued':
    case 'expired':
      return err(new AttachmentExpiredError(attachmentID));
    case 'completing':
      return err(new UploadInProgressError(attachmentID));
    case 'verified':
      return ok('verified');
    case 'rejected':
      return err(rejectionError(state.rejection));
    default: {
      const _exhaustive: never = state;
      return _exhaustive;
    }
  }
};
