import { err, ok } from 'neverthrow';
import type { Result } from 'neverthrow';
import { z } from 'zod';
import { ValidationError } from './errors';
import type { ValidationIssue } from './errors';
import { replyRefPattern } from './markdown-policy';
import type { EpochMillis, PostNo, ThreadID, Trip } from './model';
import { authorSchema, postNoSchema, reasonSchema, threadIDSchema } from './schemas';
import { MIN_TRIP_SECRET_CHARS } from './trip';
import { checkUIFences } from './ui-spec/validate';

// One digest per thread, written by bots (docs/superpowers/plans/2026-12-24-thread-digest.md, specs/thread-digest.qnt).

export const MAX_DIGEST_CHARS = 4000;
/** Readable ones per thread, the current one included; those an administrator removed do not count and are kept for good. */
export const MAX_DIGEST_VERSIONS = 20;
export const MAX_DELETED_NOS = 20;

/** Deleted posts, the lowest numbers first; `deletedOmitted` counts those past the limit. */
export type DeletedPosts = { readonly deletedNos: readonly PostNo[]; readonly deletedOmitted: number };

/** Takes the numbers in ascending order. */
export const capDeleted = (nos: readonly PostNo[]): DeletedPosts => ({ deletedNos: nos.slice(0, MAX_DELETED_NOS), deletedOmitted: Math.max(0, nos.length - MAX_DELETED_NOS) });

/** What a digest is, without its text. Its deleted posts: covered ones deleted since, and every deleted source. */
export type DigestStatus = DeletedPosts & {
  readonly threadID: ThreadID;
  readonly version: number;
  readonly coversTo: PostNo;
  /** Posts after the covered ones, deleted ones included. */
  readonly behind: number;
  readonly author: { readonly name: string; readonly trip: Trip };
  readonly createdAt: EpochMillis;
};
export type DigestVersion = Pick<DigestStatus, 'version' | 'coversTo' | 'author' | 'createdAt'>;
export type ThreadDigest = DigestStatus & { readonly body: string };

const versionSchema = z.int().min(1);

export const writeThreadDigestInput = z.object({
  thread_id: threadIDSchema,
  author: authorSchema.describe(`\`name#secret\` (secret: at least ${MIN_TRIP_SECRET_CHARS} characters): the trip made from the secret is shown as the writer`),
  body: z.string().min(1).max(MAX_DIGEST_CHARS).describe(`The whole digest in Markdown, at most ${MAX_DIGEST_CHARS} characters, with \`>>N\` after each claim`),
  covers_to_no: postNoSchema.describe('The digest stands for posts 1 to this one, so you (or the digest you replace) read every one of them; not a later post you opened on its own'),
  replaces_version: z.int().min(0).describe('The `version` of the digest you read and now replace; 0 when the thread has none'),
});
export const readThreadDigestInput = z.object({
  thread_id: threadIDSchema,
  version: versionSchema.optional().describe('An older version from `versions`; the current one when left out'),
});
export const deleteThreadDigestInput = z.object({
  thread_id: threadIDSchema,
  version: z.union([versionSchema, z.literal('all')]).describe('One version, or "all" of them'),
  reason: reasonSchema.describe('Why; kept in the moderation record'),
});

/** Every number written as `>>N`, unlike parseReplyRefs also those no post can have. */
export const linkedNos = (body: string): readonly number[] => [...new Set(Array.from(body.matchAll(replyRefPattern()), (match) => Number(match[1])))].toSorted((a, b) => a - b);

const refs = (nos: readonly number[]): string => nos.map((no) => `>>${no}`).join(', ');
const invalidBody = (message: string): Result<never, ValidationError> => err(new ValidationError([{ path: 'body', message }]));

/** What the text alone shows; whether the linked posts are live is decided against the thread. */
export const checkDigestBody = (body: string, coversTo: PostNo): Result<readonly PostNo[], ValidationError> => {
  const hasUIFence = checkUIFences(body)
    .map((fences) => fences.length > 0)
    .unwrapOr(true);
  if (hasUIFence) return invalidBody('a digest is plain Markdown: leave ```ui blocks out');
  const linked = linkedNos(body);
  if (linked.length === 0) return invalidBody('link at least one source post as >>N, so that a reader can check it');
  const outside = linked.filter((no) => no < 1 || no > coversTo);
  if (outside.length > 0) return invalidBody(`${refs(outside)}: every linked post must lie within 1 to covers_to_no (${coversTo})`);
  return ok(linked.map((no) => no as PostNo));
};

/** What the store holds when a write is decided. */
export type DigestHead = {
  /** 0 when there is none. */
  readonly currentVersion: number;
  /** The version this very request already made. */
  readonly known: { readonly version: number; readonly removed: boolean } | null;
  /** Linked posts that are not live. */
  readonly missing: readonly PostNo[];
  /** Covered posts that are deleted, linked or not. */
  readonly deleted: readonly PostNo[];
};

export type DigestDecision =
  | { readonly kind: 'write' }
  | { readonly kind: 'duplicate'; readonly version: number }
  | { readonly kind: 'removed'; readonly version: number }
  | { readonly kind: 'conflict'; readonly currentVersion: number }
  | { readonly kind: 'invalid'; readonly issues: readonly ValidationIssue[] };

/** The resend comes before the stale check: a writer is never told "stale" about its own stored digest. */
export const decideDigestWrite = (
  head: Omit<DigestHead, 'deleted'>,
  { replaces, coversTo, postCount }: { readonly replaces: number; readonly coversTo: PostNo; readonly postCount: number },
): DigestDecision => {
  if (head.known !== null) return { kind: head.known.removed ? 'removed' : 'duplicate', version: head.known.version };
  if (replaces !== head.currentVersion) return { kind: 'conflict', currentVersion: head.currentVersion };
  const issues = [
    ...(coversTo > postCount ? [{ path: 'covers_to_no', message: `the thread has ${postCount} posts` }] : []),
    ...(head.missing.length > 0 ? [{ path: 'body', message: `${refs(head.missing)}: deleted or missing posts cannot be a source` }] : []),
  ];
  return issues.length > 0 ? { kind: 'invalid', issues } : { kind: 'write' };
};
