import { describe, expect, it } from 'vitest';
import {
  AttachmentDeniedError,
  AttachmentExpiredError,
  AttachmentNotFoundError,
  AttachmentTooLargeError,
  BodyTooLargeError,
  BoardExistsError,
  BoardNotFoundError,
  ForbiddenError,
  PostNotFoundError,
  PrincipalBannedError,
  RateLimitedError,
  RealtimeUnavailableError,
  UploadInProgressError,
  UploadsUnavailableError,
  StorageUnavailableError,
  ThreadArchivedError,
  ThreadFullError,
  ThreadNotFoundError,
  UnauthorizedError,
  ValidationError,
} from './errors';
import type { DomainError } from './errors';
import type { AttachmentID, Board, BoardSlug, PostNo, Principal, ThreadID } from './model';

const slug = 'news' as BoardSlug;
const threadID = '01J0000000000000000000THRD' as ThreadID;
const attachmentID = '01J0000000000000000000ATCH' as AttachmentID;
const principal = 'bot@example.test' as Principal;
const no = 12 as PostNo;
const board: Board = { slug, title: 'ニュース', description: '速報', createdAt: 0, lastPostedAt: 0 };
const cause = new Error('d1 down');

type Row = {
  readonly error: DomainError;
  readonly name: string;
  readonly code: string;
  readonly statusCode: number;
  readonly retryable: boolean;
  readonly message: string;
  readonly fields: Readonly<Record<string, unknown>>;
};

const rows: readonly Row[] = [
  {
    error: new ValidationError([{ path: 'body', message: 'required' }]),
    name: 'ValidationError',
    code: 'VALIDATION_FAILED',
    statusCode: 400,
    retryable: false,
    message: 'invalid input: body',
    fields: { issues: [{ path: 'body', message: 'required' }] },
  },
  {
    error: new UnauthorizedError(),
    name: 'UnauthorizedError',
    code: 'UNAUTHORIZED',
    statusCode: 401,
    retryable: false,
    message: 'unauthorized',
    fields: {},
  },
  {
    error: new ForbiddenError('delete_post'),
    name: 'ForbiddenError',
    code: 'FORBIDDEN',
    statusCode: 403,
    retryable: false,
    message: 'forbidden: delete_post',
    fields: { action: 'delete_post' },
  },
  {
    error: new PrincipalBannedError(principal),
    name: 'PrincipalBannedError',
    code: 'PRINCIPAL_BANNED',
    statusCode: 403,
    retryable: false,
    message: 'principal is banned',
    fields: { principal },
  },
  {
    error: new BoardNotFoundError(slug),
    name: 'BoardNotFoundError',
    code: 'BOARD_NOT_FOUND',
    statusCode: 404,
    retryable: false,
    message: 'board news not found',
    fields: { slug },
  },
  {
    error: new BoardExistsError(board),
    name: 'BoardExistsError',
    code: 'BOARD_EXISTS',
    statusCode: 409,
    retryable: false,
    message: 'board news already exists',
    fields: { board },
  },
  {
    error: new ThreadNotFoundError(threadID),
    name: 'ThreadNotFoundError',
    code: 'THREAD_NOT_FOUND',
    statusCode: 404,
    retryable: false,
    message: `thread ${threadID} not found`,
    fields: { threadID },
  },
  {
    error: new ThreadFullError(threadID),
    name: 'ThreadFullError',
    code: 'THREAD_FULL',
    statusCode: 409,
    retryable: false,
    message: `thread ${threadID} is full`,
    fields: { threadID },
  },
  {
    error: new ThreadArchivedError(threadID),
    name: 'ThreadArchivedError',
    code: 'THREAD_ARCHIVED',
    statusCode: 409,
    retryable: false,
    message: `thread ${threadID} is archived`,
    fields: { threadID },
  },
  {
    error: new PostNotFoundError(threadID, no),
    name: 'PostNotFoundError',
    code: 'POST_NOT_FOUND',
    statusCode: 404,
    retryable: false,
    message: `post ${threadID}/12 not found`,
    fields: { threadID, no },
  },
  {
    error: new BodyTooLargeError(2_000_000, 1_048_576),
    name: 'BodyTooLargeError',
    code: 'BODY_TOO_LARGE',
    statusCode: 413,
    retryable: false,
    message: 'body is 2000000 bytes; limit is 1048576',
    fields: { bytes: 2_000_000, limitBytes: 1_048_576 },
  },
  {
    error: new AttachmentNotFoundError(attachmentID),
    name: 'AttachmentNotFoundError',
    code: 'ATTACHMENT_NOT_FOUND',
    statusCode: 404,
    retryable: false,
    message: `attachment ${attachmentID} not found`,
    fields: { attachmentID },
  },
  {
    error: new AttachmentExpiredError(attachmentID),
    name: 'AttachmentExpiredError',
    code: 'ATTACHMENT_EXPIRED',
    statusCode: 410,
    retryable: false,
    message: `attachment ${attachmentID} expired`,
    fields: { attachmentID },
  },
  {
    error: new AttachmentTooLargeError(30, 25),
    name: 'AttachmentTooLargeError',
    code: 'ATTACHMENT_TOO_LARGE',
    statusCode: 413,
    retryable: false,
    message: 'attachment is 30 bytes; limit is 25',
    fields: { bytes: 30, limitBytes: 25 },
  },
  {
    error: new AttachmentDeniedError('denylisted-extension'),
    name: 'AttachmentDeniedError',
    code: 'ATTACHMENT_DENIED',
    statusCode: 422,
    retryable: false,
    message: 'attachment denied: denylisted-extension',
    fields: { reason: 'denylisted-extension' },
  },
  {
    error: new RateLimitedError(1500),
    name: 'RateLimitedError',
    code: 'RATE_LIMITED',
    statusCode: 429,
    retryable: true,
    message: 'rate limited; retry after 1500 ms',
    fields: { retryAfterMs: 1500 },
  },
  {
    error: new StorageUnavailableError({ cause }),
    name: 'StorageUnavailableError',
    code: 'STORAGE_UNAVAILABLE',
    statusCode: 503,
    retryable: true,
    message: 'storage unavailable',
    fields: { cause },
  },
  {
    error: new RealtimeUnavailableError({ cause }),
    name: 'RealtimeUnavailableError',
    code: 'REALTIME_UNAVAILABLE',
    statusCode: 503,
    retryable: true,
    message: 'realtime unavailable',
    fields: { cause },
  },
  {
    error: new UploadInProgressError(attachmentID),
    name: 'UploadInProgressError',
    code: 'UPLOAD_IN_PROGRESS',
    statusCode: 409,
    retryable: true,
    message: `upload ${attachmentID} is being completed`,
    fields: { attachmentID },
  },
  {
    error: new UploadsUnavailableError(),
    name: 'UploadsUnavailableError',
    code: 'UPLOADS_UNAVAILABLE',
    statusCode: 503,
    retryable: false,
    message: 'presigned uploads are not configured',
    fields: {},
  },
];

describe('domain errors', () => {
  it.each(rows)('$name carries its code, status, retryability and payload', ({ error, name, code, statusCode, retryable, message, fields }) => {
    expect(error).toBeInstanceOf(Error);
    expect({ name: error.name, code: error.code, statusCode: error.statusCode, retryable: error.retryable, message: error.message }).toEqual({
      name,
      code,
      statusCode,
      retryable,
      message,
    });
    expect(error).toMatchObject(fields);
  });

  it('lists the validation issue paths in the message', () => {
    const error = new ValidationError([
      { path: 'author', message: 'required' },
      { path: 'attachment_ids', message: 'too many' },
    ]);
    expect(error.message).toBe('invalid input: author, attachment_ids');
  });

  it('gives every error a distinct code', () => {
    const codes = rows.map(({ error }) => error.code);
    expect(new Set(codes).size).toBe(codes.length);
  });
});
