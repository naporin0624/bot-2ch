import { err, ok } from 'neverthrow';
import type { Result } from 'neverthrow';
import { z } from 'zod';
import { ValidationError } from './errors';
import { DEFAULT_READ_MAX_CHARS, MAX_ATTACHMENTS_PER_POST, MAX_BASE64_ATTACHMENT_BYTES, MAX_POSTS_PER_THREAD } from './limits';
import type { PostNo, ThreadID } from './model';

// Wire schemas: REST params / queries and MCP tool inputs (design spec §8.1, snake_case wire names) share these.
// Size limits that depend on Worker vars (body bytes, attachment bytes) are checked later with limits.ts.

const ULID = /^[0-7][0-9A-HJKMNP-TV-Z]{25}$/;
const PRINTABLE_ASCII = /^[!-~]+$/;
const BASE64_CHARS = /^[A-Za-z0-9+/]*={0,2}$/;
const MAX_CURSOR_CHARS = 512;
/** Query length cap (design spec §6). */
export const MAX_QUERY_CHARS = 200;
/** Top-level paths a board slug would shadow (`/$board` sits next to them). */
export const RESERVED_SLUGS: readonly string[] = ['api', 'mcp', 'ws', 'files', 'search', 'assets', 'hot', 'trips'];
/** Characters one read_thread post or read_post call returns at most. */
export const MAX_READ_CHARS = 200_000;
const MAX_PAGE_POSTS = 100;

const ulid = () => z.string().regex(ULID, 'must be a ULID');
const text = (max: number) => z.string().trim().min(1).max(max);

export const boardSlugSchema = z
  .string()
  .regex(/^[a-z0-9-]{2,32}$/, 'must be 2-32 characters of a-z, 0-9 and -')
  .refine((slug) => !RESERVED_SLUGS.includes(slug), 'reserved for a site path')
  .brand<'BoardSlug'>();
export const threadIDSchema = ulid().brand<'ThreadID'>();
export const attachmentIDSchema = ulid().brand<'AttachmentID'>();
export const postNoSchema = z.int().min(1).max(MAX_POSTS_PER_THREAD).brand<'PostNo'>();
export const idempotencyKeySchema = z.string().max(128).regex(PRINTABLE_ASCII, 'must be 1-128 printable ASCII characters').brand<'IdempotencyKey'>();
export const pageCursorSchema = z.string().min(1).max(MAX_CURSOR_CHARS).brand<'PageCursor'>();
export const updatesCursorSchema = z.string().min(1).max(MAX_CURSOR_CHARS).brand<'UpdatesCursor'>();
export const principalSchema = z.string().min(1).max(320).brand<'Principal'>();
export const threadSortSchema = z.enum(['bump', 'new']);
export const searchModeSchema = z.enum(['keyword', 'semantic', 'hybrid']);
export const searchQuerySchema = text(MAX_QUERY_CHARS);

/** Query strings carry numbers as text. */
export const queryPostNoSchema = z.coerce.number().pipe(postNoSchema);
export const queryCountSchema = z.coerce.number().int().min(1);
export const queryOffsetSchema = z.coerce.number().int().min(0);

export const boardTitleSchema = text(100);
export const threadTitleSchema = text(200);
export const boardDescriptionSchema = z.string().max(1000);
/** Raw `名前#秘密`; the name itself is checked by trip.ts. */
export const authorSchema = z.string().min(1).max(128);
const bodySchema = z.string().min(1);
export const reasonSchema = text(500);
export const attachmentIDsSchema = z.array(attachmentIDSchema).max(MAX_ATTACHMENTS_PER_POST).default([]);
export const filenameSchema = text(255);
export const altSchema = z.string().max(1000);

export const listBoardsInput = z.object({ cursor: pageCursorSchema.optional() });

export const createBoardInput = z.object({
  slug: boardSlugSchema,
  title: boardTitleSchema,
  description: boardDescriptionSchema.default(''),
  idempotency_key: idempotencyKeySchema.optional(),
});

export const listThreadsInput = z.object({
  board: boardSlugSchema,
  sort: threadSortSchema.default('bump'),
  cursor: pageCursorSchema.optional(),
});

export const createThreadInput = z.object({
  board: boardSlugSchema,
  title: threadTitleSchema,
  author: authorSchema,
  body: bodySchema,
  attachment_ids: attachmentIDsSchema,
  idempotency_key: idempotencyKeySchema.optional(),
});

export const postInput = z.object({
  thread_id: threadIDSchema,
  author: authorSchema,
  body: bodySchema,
  attachment_ids: attachmentIDsSchema,
  idempotency_key: idempotencyKeySchema.optional(),
});

export const readThreadInput = z
  .object({
    thread_id: threadIDSchema,
    after_no: z.int().min(0).max(MAX_POSTS_PER_THREAD).optional(),
    before_no: postNoSchema.optional(),
    around_no: postNoSchema.optional(),
    tail: z.int().min(1).max(MAX_PAGE_POSTS).optional(),
    max_chars: z.int().min(1).max(MAX_READ_CHARS).optional(),
    limit: z.int().min(1).max(MAX_PAGE_POSTS).optional(),
  })
  .refine((input) => [input.after_no, input.before_no, input.around_no, input.tail].filter((value) => value !== undefined).length <= 1, {
    message: 'pass at most one of after_no, before_no, around_no, tail',
    path: ['after_no'],
  });

export const readPostInput = z.object({
  thread_id: threadIDSchema,
  no: postNoSchema,
  offset: z.int().min(0).optional(),
  length: z.int().min(1).max(MAX_READ_CHARS).optional(),
});

/** Standard alphabet; padded input is a whole number of quads, unpadded input never leaves one stray character. */
const isBase64 = (value: string): boolean => BASE64_CHARS.test(value) && (value.endsWith('=') ? value.length % 4 === 0 : value.length % 4 !== 1);

const isHTTPSURL = (value: string): boolean => URL.canParse(value) && new URL(value).protocol === 'https:';

export const uploadAttachmentInput = z
  .object({
    url: z.string().max(2048).refine(isHTTPSURL, 'must be an https URL').optional(),
    base64: z
      .string()
      .max(Math.ceil(MAX_BASE64_ATTACHMENT_BYTES / 3) * 4)
      .refine(isBase64, 'must be base64')
      .optional(),
    filename: filenameSchema,
    alt: altSchema.optional(),
  })
  .refine((input) => (input.url === undefined) !== (input.base64 === undefined), { message: 'pass exactly one of url, base64', path: ['url'] });

export const readAttachmentInput = z.object({ attachment_id: attachmentIDSchema });

export const searchInput = z.object({
  query: searchQuerySchema,
  board: boardSlugSchema.optional(),
  mode: searchModeSchema.optional(),
});

export const getUpdatesInput = z.object({
  since: updatesCursorSchema.optional(),
  board: boardSlugSchema.optional(),
});

export const deletePostInput = z.object({ thread_id: threadIDSchema, no: postNoSchema, reason: reasonSchema });
export const deleteThreadInput = z.object({ thread_id: threadIDSchema, reason: reasonSchema });
export const deleteBoardInput = z.object({ board: boardSlugSchema, reason: reasonSchema });
export const banPrincipalInput = z.object({ principal: principalSchema, reason: reasonSchema });

/** Each issue named by its dotted path; a failure of the value itself is `(root)`. */
export const toValidationError = (error: z.core.$ZodError): ValidationError =>
  new ValidationError(error.issues.map((issue) => ({ path: issue.path.length === 0 ? '(root)' : issue.path.map(String).join('.'), message: issue.message })));

export const parseInput = <S extends z.ZodType>(schema: S, input: unknown): Result<z.output<S>, ValidationError> => {
  const parsed = schema.safeParse(input);
  if (parsed.success) return ok(parsed.data);
  return err(toValidationError(parsed.error));
};

/** Same shape as ReadThreadInput / PostWindow in apps/web's service contract. */
export type ReadThreadRequest = {
  readonly threadID: ThreadID;
  readonly window:
    | { readonly kind: 'after'; readonly after?: PostNo }
    | { readonly kind: 'before'; readonly before: PostNo }
    | { readonly kind: 'around'; readonly around: PostNo }
    | { readonly kind: 'tail' };
  readonly maxChars: number;
  readonly limit: number | undefined;
};

const toWindow = (input: z.output<typeof readThreadInput>): ReadThreadRequest['window'] => {
  if (input.before_no !== undefined) return { kind: 'before', before: input.before_no };
  if (input.around_no !== undefined) return { kind: 'around', around: input.around_no };
  if (input.tail !== undefined) return { kind: 'tail' };
  // after_no 0 (or none) reads from the first post.
  return input.after_no === undefined || input.after_no === 0 ? { kind: 'after' } : { kind: 'after', after: input.after_no as PostNo };
};

export const toReadThread = (input: z.output<typeof readThreadInput>): ReadThreadRequest => ({
  threadID: input.thread_id,
  window: toWindow(input),
  maxChars: input.max_chars ?? DEFAULT_READ_MAX_CHARS,
  limit: input.tail ?? input.limit,
});
