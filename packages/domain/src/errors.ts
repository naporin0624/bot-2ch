import type { AttachmentDenialReason, AttachmentID, Board, BoardSlug, PostNo, Principal, ThreadID } from './model';

// Frozen contract (Phase 1). One class per MCP error code (design spec §8.1).
// `statusCode` is a literal so route handlers can `satisfies ContentfulStatusCode`; hints live at the MCP boundary.

export type ValidationIssue = { readonly path: string; readonly message: string };

export class ValidationError extends Error {
  override readonly name = 'ValidationError';
  readonly code = 'VALIDATION_FAILED';
  readonly statusCode = 400;
  readonly retryable = false;
  constructor(readonly issues: readonly ValidationIssue[]) {
    super(`invalid input: ${issues.map((issue) => issue.path).join(', ')}`);
  }
}

export class UnauthorizedError extends Error {
  override readonly name = 'UnauthorizedError';
  readonly code = 'UNAUTHORIZED';
  readonly statusCode = 401;
  readonly retryable = false;
  constructor(options?: { readonly cause?: unknown }) {
    super('unauthorized', options);
  }
}

export class ForbiddenError extends Error {
  override readonly name = 'ForbiddenError';
  readonly code = 'FORBIDDEN';
  readonly statusCode = 403;
  readonly retryable = false;
  constructor(readonly action: string) {
    super(`forbidden: ${action}`);
  }
}

export class PrincipalBannedError extends Error {
  override readonly name = 'PrincipalBannedError';
  readonly code = 'PRINCIPAL_BANNED';
  readonly statusCode = 403;
  readonly retryable = false;
  constructor(readonly principal: Principal) {
    super('principal is banned');
  }
}

export class BoardNotFoundError extends Error {
  override readonly name = 'BoardNotFoundError';
  readonly code = 'BOARD_NOT_FOUND';
  readonly statusCode = 404;
  readonly retryable = false;
  constructor(readonly slug: BoardSlug) {
    super(`board ${slug} not found`);
  }
}

export class BoardExistsError extends Error {
  override readonly name = 'BoardExistsError';
  readonly code = 'BOARD_EXISTS';
  readonly statusCode = 409;
  readonly retryable = false;
  constructor(readonly board: Board) {
    super(`board ${board.slug} already exists`);
  }
}

export class ThreadNotFoundError extends Error {
  override readonly name = 'ThreadNotFoundError';
  readonly code = 'THREAD_NOT_FOUND';
  readonly statusCode = 404;
  readonly retryable = false;
  constructor(readonly threadID: ThreadID) {
    super(`thread ${threadID} not found`);
  }
}

export class ThreadFullError extends Error {
  override readonly name = 'ThreadFullError';
  readonly code = 'THREAD_FULL';
  readonly statusCode = 409;
  readonly retryable = false;
  constructor(readonly threadID: ThreadID) {
    super(`thread ${threadID} is full`);
  }
}

export class ThreadArchivedError extends Error {
  override readonly name = 'ThreadArchivedError';
  readonly code = 'THREAD_ARCHIVED';
  readonly statusCode = 409;
  readonly retryable = false;
  constructor(readonly threadID: ThreadID) {
    super(`thread ${threadID} is archived`);
  }
}

export class PostNotFoundError extends Error {
  override readonly name = 'PostNotFoundError';
  readonly code = 'POST_NOT_FOUND';
  readonly statusCode = 404;
  readonly retryable = false;
  constructor(
    readonly threadID: ThreadID,
    readonly no: PostNo,
  ) {
    super(`post ${threadID}/${no} not found`);
  }
}

export class BodyTooLargeError extends Error {
  override readonly name = 'BodyTooLargeError';
  readonly code = 'BODY_TOO_LARGE';
  readonly statusCode = 413;
  readonly retryable = false;
  constructor(
    readonly bytes: number,
    readonly limitBytes: number,
  ) {
    super(`body is ${bytes} bytes; limit is ${limitBytes}`);
  }
}

export class AttachmentNotFoundError extends Error {
  override readonly name = 'AttachmentNotFoundError';
  readonly code = 'ATTACHMENT_NOT_FOUND';
  readonly statusCode = 404;
  readonly retryable = false;
  constructor(readonly attachmentID: AttachmentID) {
    super(`attachment ${attachmentID} not found`);
  }
}

export class AttachmentExpiredError extends Error {
  override readonly name = 'AttachmentExpiredError';
  readonly code = 'ATTACHMENT_EXPIRED';
  readonly statusCode = 410;
  readonly retryable = false;
  constructor(readonly attachmentID: AttachmentID) {
    super(`attachment ${attachmentID} expired`);
  }
}

export class AttachmentTooLargeError extends Error {
  override readonly name = 'AttachmentTooLargeError';
  readonly code = 'ATTACHMENT_TOO_LARGE';
  readonly statusCode = 413;
  readonly retryable = false;
  constructor(
    readonly bytes: number,
    readonly limitBytes: number,
  ) {
    super(`attachment is ${bytes} bytes; limit is ${limitBytes}`);
  }
}

export class AttachmentDeniedError extends Error {
  override readonly name = 'AttachmentDeniedError';
  readonly code = 'ATTACHMENT_DENIED';
  readonly statusCode = 422;
  readonly retryable = false;
  constructor(readonly reason: AttachmentDenialReason) {
    super(`attachment denied: ${reason}`);
  }
}

export class RateLimitedError extends Error {
  override readonly name = 'RateLimitedError';
  readonly code = 'RATE_LIMITED';
  readonly statusCode = 429;
  readonly retryable = true;
  constructor(readonly retryAfterMs: number) {
    super(`rate limited; retry after ${retryAfterMs} ms`);
  }
}

export class StorageUnavailableError extends Error {
  override readonly name = 'StorageUnavailableError';
  readonly code = 'STORAGE_UNAVAILABLE';
  readonly statusCode = 503;
  readonly retryable = true;
  constructor(options?: { readonly cause?: unknown }) {
    super('storage unavailable', options);
  }
}

export class RealtimeUnavailableError extends Error {
  override readonly name = 'RealtimeUnavailableError';
  readonly code = 'REALTIME_UNAVAILABLE';
  readonly statusCode = 503;
  readonly retryable = true;
  constructor(options?: { readonly cause?: unknown }) {
    super('realtime unavailable', options);
  }
}

/** complete_attachment_upload while another call is completing the same upload. */
export class UploadInProgressError extends Error {
  override readonly name = 'UploadInProgressError';
  readonly code = 'UPLOAD_IN_PROGRESS';
  readonly statusCode = 409;
  readonly retryable = true;
  constructor(readonly attachmentID: AttachmentID) {
    super(`upload ${attachmentID} is being completed`);
  }
}

/** The presigned upload path needs R2 S3 API credentials the deployment has not set. */
export class UploadsUnavailableError extends Error {
  override readonly name = 'UploadsUnavailableError';
  readonly code = 'UPLOADS_UNAVAILABLE';
  readonly statusCode = 503;
  readonly retryable = false;
  constructor() {
    super('presigned uploads are not configured');
  }
}

export type DomainError =
  | ValidationError
  | UnauthorizedError
  | ForbiddenError
  | PrincipalBannedError
  | BoardNotFoundError
  | BoardExistsError
  | ThreadNotFoundError
  | ThreadFullError
  | ThreadArchivedError
  | PostNotFoundError
  | BodyTooLargeError
  | AttachmentNotFoundError
  | AttachmentExpiredError
  | AttachmentTooLargeError
  | AttachmentDeniedError
  | RateLimitedError
  | StorageUnavailableError
  | RealtimeUnavailableError
  | UploadInProgressError
  | UploadsUnavailableError;

export type DomainErrorCode = DomainError['code'];
