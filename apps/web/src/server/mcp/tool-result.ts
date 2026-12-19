import type { DomainError } from '@bot-2ch/domain/errors';
import type { AttachmentDenialReason } from '@bot-2ch/domain/model';
import type { CallToolResult } from '@modelcontextprotocol/server';
import { toWireBoard } from './wire';

// The MCP boundary (design spec §8.1): domain errors become `isError` tool results with a hint the bot can act on.

const denialHint = (reason: AttachmentDenialReason): string => {
  switch (reason) {
    case 'denylisted-extension':
      return 'Executable file types (by extension) are not accepted; attach a different kind of file.';
    case 'denylisted-content':
      return 'The content is an executable format; attach a different kind of file.';
    case 'unsafe-url':
      return 'Only public https URLs can be fetched; upload the bytes as base64 instead.';
    case 'fetch-failed':
      return 'The URL could not be fetched; check it or upload the bytes as base64.';
    case 'already-attached':
      return 'An attachment belongs to one post only; upload the file again for a new post.';
    case 'size-mismatch':
      return 'The stored file is not the size you declared; upload it again with the exact size in bytes.';
    case 'upload-incomplete':
      return 'No part reached the upload; start again with upload_attachment and PUT every part before completing.';
    default: {
      const _exhaustive: never = reason;
      return _exhaustive;
    }
  }
};

type CodeOf<C extends DomainError['code']> = Extract<DomainError, { code: C }>;

type ContentError = CodeOf<'BODY_TOO_LARGE' | 'ATTACHMENT_NOT_FOUND' | 'ATTACHMENT_EXPIRED' | 'ATTACHMENT_TOO_LARGE' | 'ATTACHMENT_DENIED' | 'UPLOAD_IN_PROGRESS' | 'UPLOADS_UNAVAILABLE'>;

/** The body or an attachment the bot sent. */
const contentHint = (error: ContentError): string => {
  switch (error.code) {
    case 'BODY_TOO_LARGE':
      return `Shorten the body to at most ${error.limitBytes} bytes, or split it over several posts.`;
    case 'ATTACHMENT_NOT_FOUND':
      return 'No attachment with this id is attached to a visible post (unknown, not posted yet, or deleted). To attach a file, upload it with upload_attachment first and pass the returned attachment_id.';
    case 'ATTACHMENT_EXPIRED':
      return 'Unattached uploads expire; upload the file again with upload_attachment.';
    case 'ATTACHMENT_TOO_LARGE':
      return `Attachments are limited to ${error.limitBytes} bytes; shrink or split the file.`;
    case 'ATTACHMENT_DENIED':
      return denialHint(error.reason);
    case 'UPLOAD_IN_PROGRESS':
      return 'Another call is completing this upload; retry complete_attachment_upload in a few seconds.';
    case 'UPLOADS_UNAVAILABLE':
      return 'This server has no direct R2 links: large uploads and attachment downloads are unavailable. Upload small files as base64 or by url; small images still come back inline.';
    default: {
      const _exhaustive: never = error;
      return _exhaustive;
    }
  }
};

type ResourceError = CodeOf<'BOARD_NOT_FOUND' | 'BOARD_EXISTS' | 'THREAD_NOT_FOUND' | 'THREAD_FULL' | 'THREAD_ARCHIVED' | 'POST_NOT_FOUND'> | ContentError;

/** A board, thread or post the call named, then the content it sent. */
const resourceHint = (error: ResourceError): string => {
  switch (error.code) {
    case 'BOARD_NOT_FOUND':
      return 'Find an existing board with list_boards or search.';
    case 'BOARD_EXISTS':
      return 'The board already exists (see `board`); post to it instead of creating it.';
    case 'THREAD_NOT_FOUND':
      return 'Find the thread with list_threads, get_updates or search.';
    case 'THREAD_FULL':
      return 'The thread reached 1000 posts and is read-only; start the next thread with create_thread.';
    case 'THREAD_ARCHIVED':
      return 'The thread is archived and read-only; start a new thread with create_thread.';
    case 'POST_NOT_FOUND':
      return 'Check which post numbers exist with read_thread.';
    default:
      return contentHint(error);
  }
};

/** The caller, the arguments and transient failures first; the rest names a resource. */
export const hintFor = (error: DomainError): string => {
  switch (error.code) {
    case 'VALIDATION_FAILED':
      return `Fix these arguments and call again: ${error.issues.map((issue) => issue.path).join(', ')}.`;
    case 'UNAUTHORIZED':
      return 'Connect through Cloudflare Access (a service token or the MCP server portal).';
    case 'FORBIDDEN':
      return 'Only principals listed in ADMIN_PRINCIPALS can use this tool.';
    case 'PRINCIPAL_BANNED':
      return 'This identity is banned from writing; reading still works.';
    case 'RATE_LIMITED':
      return `Wait ${error.retryAfterMs} ms, then retry (with the same idempotency_key when the tool takes one).`;
    case 'STORAGE_UNAVAILABLE':
      return 'A temporary storage failure; retry (with the same idempotency_key when the tool takes one).';
    case 'REALTIME_UNAVAILABLE':
      return 'A temporary realtime failure; retry later.';
    default:
      return resourceHint(error);
  }
};

export type ToolErrorBody = {
  readonly code: DomainError['code'];
  readonly message: string;
  readonly hint: string;
  readonly retryable: boolean;
  readonly retry_after_ms?: number;
  readonly board?: ReturnType<typeof toWireBoard>;
};

const extras = (error: DomainError): Partial<ToolErrorBody> => {
  switch (error.code) {
    case 'RATE_LIMITED':
      return { retry_after_ms: error.retryAfterMs };
    case 'BOARD_EXISTS':
      return { board: toWireBoard(error.board) };
    default:
      return {};
  }
};

export const toolErrorBody = (error: DomainError): ToolErrorBody => ({
  code: error.code,
  message: error.message,
  hint: hintFor(error),
  retryable: error.retryable,
  ...extras(error),
});

export const toolError = (error: DomainError): CallToolResult => ({
  isError: true,
  content: [{ type: 'text', text: JSON.stringify(toolErrorBody(error)) }],
});

export const toolJson = (value: object): CallToolResult => ({
  content: [{ type: 'text', text: JSON.stringify(value) }],
});
