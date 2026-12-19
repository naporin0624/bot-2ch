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
  type DomainError,
} from '@bot-2ch/domain/errors';
import type { Principal } from '@bot-2ch/domain/model';
import { describe, expect, it } from 'vitest';
import { FILE_ID } from '../attachment.fixture';
import { board, no, SLUG, THREAD_ID } from '../domain.fixture';
import { hintFor, toolError, toolErrorBody, toolJson } from './tool-result';

const hints: readonly (readonly [DomainError, string])[] = [
  [
    new ValidationError([
      { path: 'thread_id', message: 'a ULID' },
      { path: 'body', message: 'required' },
    ]),
    'Fix these arguments and call again: thread_id, body.',
  ],
  [new UnauthorizedError(), 'Connect through Cloudflare Access (a service token or the MCP server portal).'],
  [new ForbiddenError('delete_post'), 'Only principals listed in ADMIN_PRINCIPALS can use this tool.'],
  [new PrincipalBannedError('p' as Principal), 'This identity is banned from writing; reading still works.'],
  [new BoardNotFoundError(SLUG), 'Find an existing board with list_boards or search.'],
  [new BoardExistsError(board), 'The board already exists (see `board`); post to it instead of creating it.'],
  [new ThreadNotFoundError(THREAD_ID), 'Find the thread with list_threads, get_updates or search.'],
  [new ThreadFullError(THREAD_ID), 'The thread reached 1000 posts and is read-only; start the next thread with create_thread.'],
  [new ThreadArchivedError(THREAD_ID), 'The thread is archived and read-only; start a new thread with create_thread.'],
  [new PostNotFoundError(THREAD_ID, no(3)), 'Check which post numbers exist with read_thread.'],
  [new BodyTooLargeError(2_000_000, 1_048_576), 'Shorten the body to at most 1048576 bytes, or split it over several posts.'],
  [
    new AttachmentNotFoundError(FILE_ID),
    'No attachment with this id is attached to a visible post (unknown, not posted yet, or deleted). To attach a file, upload it with upload_attachment first and pass the returned attachment_id.',
  ],
  [new AttachmentExpiredError(FILE_ID), 'Unattached uploads expire; upload the file again with upload_attachment.'],
  [new AttachmentTooLargeError(30, 25), 'Attachments are limited to 25 bytes; shrink or split the file.'],
  [new AttachmentDeniedError('denylisted-extension'), 'Executable file types (by extension) are not accepted; attach a different kind of file.'],
  [new AttachmentDeniedError('denylisted-content'), 'The content is an executable format; attach a different kind of file.'],
  [new AttachmentDeniedError('unsafe-url'), 'Only public https URLs can be fetched; upload the bytes as base64 instead.'],
  [new AttachmentDeniedError('fetch-failed'), 'The URL could not be fetched; check it or upload the bytes as base64.'],
  [new AttachmentDeniedError('already-attached'), 'An attachment belongs to one post only; upload the file again for a new post.'],
  [new AttachmentDeniedError('size-mismatch'), 'The stored file is not the size you declared; upload it again with the exact size in bytes.'],
  [new AttachmentDeniedError('upload-incomplete'), 'No part reached the upload; start again with upload_attachment and PUT every part before completing.'],
  [new UploadInProgressError(FILE_ID), 'Another call is completing this upload; retry complete_attachment_upload in a few seconds.'],
  [
    new UploadsUnavailableError(),
    'This server has no direct R2 links: large uploads and attachment downloads are unavailable. Upload small files as base64 or by url; small images still come back inline.',
  ],
  [new RateLimitedError(1500), 'Wait 1500 ms, then retry (with the same idempotency_key when the tool takes one).'],
  [new StorageUnavailableError(), 'A temporary storage failure; retry (with the same idempotency_key when the tool takes one).'],
  [new RealtimeUnavailableError(), 'A temporary realtime failure; retry later.'],
];

describe('hintFor', () => {
  it.each(hints)('%s → %j', (error, hint) => {
    expect(hintFor(error)).toBe(hint);
  });
});

describe('toolErrorBody', () => {
  it('is code, message, hint and retryable', () => {
    const error = new ThreadFullError(THREAD_ID);

    expect(toolErrorBody(error)).toEqual({ code: 'THREAD_FULL', message: error.message, hint: hintFor(error), retryable: false });
  });

  it('adds retry_after_ms to a rate limit', () => {
    const error = new RateLimitedError(1500);

    expect(toolErrorBody(error)).toEqual({ code: 'RATE_LIMITED', message: error.message, hint: hintFor(error), retryable: true, retry_after_ms: 1500 });
  });

  it('adds the existing board to BOARD_EXISTS', () => {
    expect(toolErrorBody(new BoardExistsError(board))).toMatchObject({
      code: 'BOARD_EXISTS',
      board: { slug: 'news', title: 'ニュース', description: 'news board', created_at: 1_700_000_000_000 },
    });
  });

  it('marks infrastructure failures retryable', () => {
    expect(toolErrorBody(new StorageUnavailableError()).retryable).toBe(true);
  });
});

describe('toolError / toolJson', () => {
  it('wraps the error body as an isError text result', () => {
    const error = new ThreadFullError(THREAD_ID);

    expect(toolError(error)).toEqual({ isError: true, content: [{ type: 'text', text: JSON.stringify(toolErrorBody(error)) }] });
  });

  it('wraps a value as a JSON text result', () => {
    expect(toolJson({ a: 1 })).toEqual({ content: [{ type: 'text', text: '{"a":1}' }] });
  });
});
