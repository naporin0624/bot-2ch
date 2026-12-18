import { Result, err, ok } from 'neverthrow';
import { BodyTooLargeError, ValidationError } from './errors';
import type { ValidationIssue } from './errors';

const KiB = 1024;
const MiB = 1024 * KiB;

/** Posts a thread can hold; the 1000th post makes it `full` (dat落ち, design spec Q4). */
export const MAX_POSTS_PER_THREAD = 1000;

/** Attachments one post can carry (design spec R4). */
export const MAX_ATTACHMENTS_PER_POST = 4;

/** An upload that is not attached within this time is swept by the Cron (design spec §5). */
export const ATTACHMENT_TTL_MS = 24 * 60 * 60 * 1000;

/** Bodies up to this size live in D1 (`body_inline`); larger ones go to R2 (design spec §5). */
export const INLINE_BODY_MAX_BYTES = 64 * KiB;

/** Characters kept in D1 as `excerpt` (design spec §5). */
export const EXCERPT_CHARS = 280;

/** read_thread's default `max_chars` (design spec §8.1). */
export const DEFAULT_READ_MAX_CHARS = 20_000;

/** Decoded size cap of an `upload_attachment({ base64 })` payload. */
export const MAX_BASE64_ATTACHMENT_BYTES = 5 * MiB;

/** Room for the JSON-RPC envelope and the other arguments in the /mcp body limit. */
export const REQUEST_SLACK_BYTES = 64 * KiB;

export type Limits = {
  readonly maxBodyBytes: number;
  readonly maxImageBytes: number;
  readonly maxAttachmentBytes: number;
};

export const DEFAULT_LIMITS: Limits = { maxBodyBytes: MiB, maxImageBytes: 10 * MiB, maxAttachmentBytes: 25 * MiB };

export const utf8ByteLength = (text: string): number => new TextEncoder().encode(text).length;

export type BodyPlacement = { readonly bytes: number; readonly storage: 'inline' | 'r2' };

export const checkBody = (body: string, maxBytes: number): Result<BodyPlacement, BodyTooLargeError> => {
  const bytes = utf8ByteLength(body);
  if (bytes > maxBytes) return err(new BodyTooLargeError(bytes, maxBytes));
  return ok({ bytes, storage: bytes > INLINE_BODY_MAX_BYTES ? 'r2' : 'inline' });
};

/** The first EXCERPT_CHARS code points (never half a surrogate pair). */
export const excerptOf = (body: string): string => Array.from(body).slice(0, EXCERPT_CHARS).join('');

/** The wrangler vars of design spec §14; unset or empty means the default. */
export type LimitVars = {
  readonly MAX_BODY_BYTES?: string;
  readonly MAX_IMAGE_BYTES?: string;
  readonly MAX_ATTACHMENT_BYTES?: string;
};

const parseBytes = (name: keyof LimitVars, raw: string | undefined, fallback: number): Result<number, ValidationIssue> => {
  const text = raw?.trim() ?? '';
  if (text === '') return ok(fallback);
  const value = Number(text);
  if (!/^[1-9][0-9]*$/.test(text) || !Number.isSafeInteger(value)) return err({ path: name, message: 'must be a positive integer (bytes)' });
  return ok(value);
};

export const parseLimits = (vars: LimitVars): Result<Limits, ValidationError> =>
  Result.combineWithAllErrors([
    parseBytes('MAX_BODY_BYTES', vars.MAX_BODY_BYTES, DEFAULT_LIMITS.maxBodyBytes),
    parseBytes('MAX_IMAGE_BYTES', vars.MAX_IMAGE_BYTES, DEFAULT_LIMITS.maxImageBytes),
    parseBytes('MAX_ATTACHMENT_BYTES', vars.MAX_ATTACHMENT_BYTES, DEFAULT_LIMITS.maxAttachmentBytes),
  ])
    .map(([maxBodyBytes, maxImageBytes, maxAttachmentBytes]) => ({ maxBodyBytes, maxImageBytes, maxAttachmentBytes }))
    .mapErr((issues) => new ValidationError(issues));

/** The /mcp `bodyLimit`: body cap + base64 attachment cap (4 chars per 3 bytes) + slack (design spec §5). */
export const requestBodyLimit = (limits: Limits, maxBase64Bytes: number = MAX_BASE64_ATTACHMENT_BYTES): number => limits.maxBodyBytes + Math.ceil(maxBase64Bytes / 3) * 4 + REQUEST_SLACK_BYTES;
