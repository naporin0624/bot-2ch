import { ValidationError } from '@bot-2ch/domain/errors';
import { z } from 'zod';

// Wire schemas for REST params / queries and MCP tool arguments. The brands match @bot-2ch/domain/model.
// Swap these for the DOMAIN stream's schemas once they land (integrator).

const ULID = /^[0-9A-HJKMNP-TV-Z]{26}$/;
export const MAX_POSTS = 1000;

/** Top-level paths a board slug would shadow (`/$board` sits next to them). */
export const RESERVED_SLUGS: readonly string[] = ['api', 'mcp', 'ws', 'files', 'search', 'assets'];

export const boardSlugSchema = z
  .string()
  .regex(/^[a-z0-9-]{2,32}$/, 'lowercase letters, digits and -, 2 to 32 characters')
  .refine((slug) => !RESERVED_SLUGS.includes(slug), 'reserved for a site path')
  .brand<'BoardSlug'>();
export const threadIDSchema = z.string().regex(ULID, 'a ULID').brand<'ThreadID'>();
export const attachmentIDSchema = z.string().regex(ULID, 'a ULID').brand<'AttachmentID'>();
export const postNoSchema = z.number().int().min(1).max(MAX_POSTS).brand<'PostNo'>();
export const principalSchema = z.string().min(1).max(320).brand<'Principal'>();
export const pageCursorSchema = z.string().min(1).max(512).brand<'PageCursor'>();
export const updatesCursorSchema = z.string().min(1).max(512).brand<'UpdatesCursor'>();
export const idempotencyKeySchema = z.string().min(1).max(128).brand<'IdempotencyKey'>();
export const threadSortSchema = z.enum(['bump', 'new']);
export const searchModeSchema = z.enum(['keyword', 'semantic', 'hybrid']);

/** Query strings carry numbers as text. */
export const queryPostNoSchema = z.coerce.number().pipe(postNoSchema);
export const queryCountSchema = z.coerce.number().int().min(1);
export const queryOffsetSchema = z.coerce.number().int().min(0);

export const toValidationError = (error: z.core.$ZodError): ValidationError =>
  new ValidationError(error.issues.map((issue) => ({ path: issue.path.length === 0 ? '(root)' : issue.path.join('.'), message: issue.message })));
