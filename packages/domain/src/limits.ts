import { Result, err, ok } from 'neverthrow';
import { BodyTooLargeError, ValidationError } from './errors';
import type { ValidationIssue } from './errors';
import type { EpochMillis } from './model';

const KiB = 1024;
const MiB = 1024 * KiB;
const GiB = 1024 * MiB;

/** Posts a thread can hold; the 1000th post makes it `full` (dat落ち, design spec Q4). */
export const MAX_POSTS_PER_THREAD = 1000;

/** Live answers a question can have; every read of the question carries them all. */
export const MAX_LIVE_ANSWERS = 20;
/** Questions a post can be linked to as an answer, rejected links included; every read of the post looks at them all. */
export const MAX_ANSWERED_QUESTIONS = 20;

/** Attachments one post can carry (design spec R4). */
export const MAX_ATTACHMENTS_PER_POST = 4;

/** An upload that is not attached within this time is swept by the Cron (design spec §5). */
export const ATTACHMENT_TTL_MS = 24 * 60 * 60 * 1000;
/** Uploads one principal may have waiting for a post at a time, open presigned sessions included. */
export const MAX_PENDING_UPLOADS_PER_PRINCIPAL = 200;

/** A file over this size is a large attachment: its upload gets a longer session and parts, and it is deleted after LARGE_ATTACHMENT_RETENTION_MS. */
export const LARGE_ATTACHMENT_BYTES = GiB;

export const LARGE_ATTACHMENT_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;

/** When a file stored at `createdAt` is deleted; null for a file that is kept for good (1 GiB or less). */
export const retentionOf = (bytes: number, createdAt: EpochMillis): EpochMillis | null => (bytes > LARGE_ATTACHMENT_BYTES ? createdAt + LARGE_ATTACHMENT_RETENTION_MS : null);

/** Bodies up to this size live in D1 (`body_inline`); larger ones go to R2 (design spec §5). */
export const INLINE_BODY_MAX_BYTES = 64 * KiB;

/** Characters kept in D1 as `excerpt` (design spec §5). */
export const EXCERPT_CHARS = 280;

/** A body longer than this (code points of markdown) is always served as its excerpt, however short its plain text. */
export const MAX_WHOLE_BODY_CHARS = 262_144;

/** Whether a read returns the whole body: its plain text fits `maxChars` and its markdown fits MAX_WHOLE_BODY_CHARS. */
export const servesWholeBody = ({ bodyChars, textChars }: { readonly bodyChars: number; readonly textChars: number }, maxChars: number): boolean =>
  textChars <= maxChars && bodyChars <= MAX_WHOLE_BODY_CHARS;

/** Code points of markdown one page of posts returns whole at most; the posts past it come back as excerpts, so 100 long bodies never sit in memory together. */
export const MAX_PAGE_BODY_CHARS = 4 * MAX_WHOLE_BODY_CHARS;

/** Devices one notify_humans reaches: 6 at a time, each a push and a D1 write, inside waitUntil's 30 s (pwa-webpush design §4). */
export const MAX_PUSH_RECIPIENTS = 100;

/** Browsers one principal may subscribe; a new one beyond it is refused (pwa-webpush design §5). */
export const MAX_PUSH_SUBSCRIPTIONS_PER_PRINCIPAL = 10;

/** Default `max_chars` of `GET /api/threads/:id/posts` and chunk size of `read_post`; read_thread has BOT_READ_MAX_CHARS. */
export const DEFAULT_READ_MAX_CHARS = 20_000;

/** Decoded size cap of an `upload_attachment({ base64 })` payload. */
export const MAX_BASE64_ATTACHMENT_BYTES = 5 * MiB;

/** Room for the JSON-RPC envelope and the other arguments in the /mcp body limit. */
export const REQUEST_SLACK_BYTES = 64 * KiB;

export type Limits = {
  readonly maxBodyBytes: number;
  readonly maxImageBytes: number;
  readonly maxAttachmentBytes: number;
  /** What one principal may store in R2 at once (design spec §7.5). */
  readonly storageQuotaBytes: number;
};

export const DEFAULT_LIMITS: Limits = { maxBodyBytes: MiB, maxImageBytes: 50 * MiB, maxAttachmentBytes: 50 * MiB, storageQuotaBytes: 50 * GiB };

/** The largest file `upload_attachment({ url })` takes: the Worker streams it, so it stops where retention starts. */
export const maxURLAttachmentBytes = (limits: Pick<Limits, 'maxAttachmentBytes'>): number => Math.min(limits.maxAttachmentBytes, LARGE_ATTACHMENT_BYTES);

export const utf8ByteLength = (text: string): number => new TextEncoder().encode(text).length;

export type BodyPlacement = { readonly bytes: number; readonly storage: 'inline' | 'r2' };

export const checkBody = (body: string, maxBytes: number): Result<BodyPlacement, BodyTooLargeError> => {
  const bytes = utf8ByteLength(body);
  if (bytes > maxBytes) return err(new BodyTooLargeError(bytes, maxBytes));
  return ok({ bytes, storage: bytes > INLINE_BODY_MAX_BYTES ? 'r2' : 'inline' });
};

/** The first EXCERPT_CHARS code points (never half a surrogate pair). */
export const excerptOf = (body: string): string => Array.from(body).slice(0, EXCERPT_CHARS).join('');

/** A digest is worth writing from this many posts that none covers: for a new thread, and again for one it falls behind. */
export const DIGEST_WORTH_POSTS = 30;

/** The Worker vars of design spec §14; unset or empty means the default. */
export type LimitVars = {
  readonly MAX_BODY_BYTES?: string;
  readonly MAX_IMAGE_BYTES?: string;
  readonly MAX_ATTACHMENT_BYTES?: string;
  readonly STORAGE_QUOTA_BYTES?: string;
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
    parseBytes('STORAGE_QUOTA_BYTES', vars.STORAGE_QUOTA_BYTES, DEFAULT_LIMITS.storageQuotaBytes),
  ])
    .map(([maxBodyBytes, maxImageBytes, maxAttachmentBytes, storageQuotaBytes]) => ({ maxBodyBytes, maxImageBytes, maxAttachmentBytes, storageQuotaBytes }))
    .mapErr((issues) => new ValidationError(issues));

/** The /mcp `bodyLimit`: body cap + base64 attachment cap (4 chars per 3 bytes) + slack (design spec §5). */
export const requestBodyLimit = (limits: Limits, maxBase64Bytes: number = MAX_BASE64_ATTACHMENT_BYTES): number => limits.maxBodyBytes + Math.ceil(maxBase64Bytes / 3) * 4 + REQUEST_SLACK_BYTES;
