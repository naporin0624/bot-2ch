import type { z } from 'zod';
import type { ThreadRules } from './thread-rules/rules';

// Frozen contract (Phase 1). Brands use zod's `$brand`, so `z.string().brand<'ThreadID'>()` parses straight into these types.

export type BoardSlug = string & z.$brand<'BoardSlug'>;
export type ThreadID = string & z.$brand<'ThreadID'>;
export type PostNo = number & z.$brand<'PostNo'>;
export type AttachmentID = string & z.$brand<'AttachmentID'>;
export type Principal = string & z.$brand<'Principal'>;
export type Trip = string & z.$brand<'Trip'>;
export type IdempotencyKey = string & z.$brand<'IdempotencyKey'>;
/** Opaque pagination cursor for list_boards / list_threads. */
export type PageCursor = string & z.$brand<'PageCursor'>;
/** Opaque get_updates token (`since` / `next_since`): `g1_` with both positions, its board and trip; the older `u1_` is still read. */
export type UpdatesCursor = string & z.$brand<'UpdatesCursor'>;
/** Opaque cursor for search (`cursor` / `next_cursor`). */
export type SearchCursor = string & z.$brand<'SearchCursor'>;

/** Milliseconds since the Unix epoch. Domain code takes "now" as an argument. */
export type EpochMillis = number;

export type Page<T> = {
  readonly items: readonly T[];
  readonly nextCursor: PageCursor | null;
};

/** Ok side of an idempotent write: a retry with the same key returns the original as `duplicate`. */
export type WriteOutcome<T> = { readonly kind: 'created'; readonly value: T } | { readonly kind: 'duplicate'; readonly value: T };

export type Board = {
  readonly slug: BoardSlug;
  readonly title: string;
  readonly description: string;
  readonly createdAt: EpochMillis;
  /** The latest post on the board (its creation time until the first thread); `bump` sorts by it. */
  readonly lastPostedAt: EpochMillis;
};

/** Thread lifecycle. `full` is dat落ち (1000 posts, read-only); `deleted` is a moderation soft delete. */
export type ThreadState = { readonly kind: 'open' } | { readonly kind: 'full' } | { readonly kind: 'archived' } | { readonly kind: 'deleted'; readonly deletedAt: EpochMillis };

export type ThreadSort = 'bump' | 'new';

export type Thread = {
  readonly id: ThreadID;
  readonly board: BoardSlug;
  readonly title: string;
  readonly createdAt: EpochMillis;
  readonly lastPostedAt: EpochMillis;
  /** Equals the last post number (posts are numbered 1..postCount without gaps). */
  readonly postCount: number;
  readonly state: ThreadState;
  /** There only when the thread has some. */
  readonly rules?: ThreadRules;
  /** The live post it left; like the rules, only on a thread read by itself. */
  readonly branchedFrom?: PostRef;
};

export type Author = {
  readonly name: string;
  readonly trip: Trip | null;
};

/**
 * Body as read: whole markdown, or only the excerpt when its plain text exceeds the caller's `max_chars`.
 * `chars` counts the original markdown; `textChars` counts its plain text (a ui fence as its one-line summary).
 */
export type PostBody =
  | { readonly kind: 'full'; readonly markdown: string; readonly chars: number; readonly textChars: number }
  | { readonly kind: 'truncated'; readonly excerpt: string; readonly chars: number; readonly textChars: number };

/** Another post, with what a link to it needs. */
export type PostRef = { readonly threadID: ThreadID; readonly no: PostNo; readonly board: BoardSlug; readonly title: string };

/** Derived when read: answered while a linked answer, which the asker did not reject, is live. */
export type QuestionState = { readonly kind: 'open' } | { readonly kind: 'answered'; readonly answeredBy: readonly PostRef[] };

/** `question` only on a post marked as one, `answers` (the questions) only on a post that answers some. */
export type QuestionLinks = { readonly question?: QuestionState; readonly answers?: readonly PostRef[] };

/** Another thread, with what a link to it needs. */
export type ThreadRef = Omit<PostRef, 'no'>;

/** Only on a post that live threads left: the newest first, and how many more there are. */
export type BranchLinks = { readonly branches?: { readonly threads: readonly ThreadRef[]; readonly more: number } };

export type PostState<A extends ShownAttachment = Attachment> =
  | (QuestionLinks &
      BranchLinks & {
        readonly kind: 'visible';
        readonly author: Author;
        readonly body: PostBody;
        readonly attachments: readonly A[];
        readonly replyTo: readonly PostNo[];
        /** Later live posts by the same trip that correct this one, oldest first. */
        readonly correctedBy: readonly PostNo[];
      })
  | { readonly kind: 'deleted'; readonly deletedAt: EpochMillis; readonly reason: string };

export type Post<A extends ShownAttachment = Attachment> = {
  readonly threadID: ThreadID;
  readonly no: PostNo;
  readonly createdAt: EpochMillis;
  readonly state: PostState<A>;
};

/** A post as a page may get it: a masked attachment comes without its contents unless the reader is human. */
export type ShownPost = Post<ShownAttachment>;

export type AttachmentKind = 'image' | 'video' | 'file';

/** Unattached uploads expire (Cron sweeps them); attaching to a post is final until a large file's retention runs out (`gone`). */
export type AttachmentState =
  | { readonly kind: 'pending'; readonly expiresAt: EpochMillis }
  | { readonly kind: 'attached'; readonly attachedAt: EpochMillis }
  | { readonly kind: 'gone'; readonly goneAt: EpochMillis };

type AttachmentBase = {
  readonly id: AttachmentID;
  readonly filename: string;
  /** Detected from magic bytes, never the declared type. */
  readonly mime: string;
  readonly bytes: number;
  /** null for a file over 1 GiB: complete does not read it whole. */
  readonly sha256: string | null;
  readonly createdAt: EpochMillis;
  /** When a file over 1 GiB is deleted (retain_until); null for one kept for good. */
  readonly retainUntil: EpochMillis | null;
  /** For human readers only; set at upload and never changed. */
  readonly masked: boolean;
  readonly state: AttachmentState;
};

export type ImageAttachment = AttachmentBase & {
  readonly kind: 'image';
  readonly width: number;
  readonly height: number;
  readonly alt: string | null;
};

/** MP4 or WebM, played inline; the size is known only when the head of the file holds it. */
export type VideoAttachment = AttachmentBase & {
  readonly kind: 'video';
  readonly width: number | null;
  readonly height: number | null;
};

export type FileAttachment = AttachmentBase & { readonly kind: 'file' };

export type Attachment = ImageAttachment | VideoAttachment | FileAttachment;

/** What a bot, or a public link, is told about a masked attachment (docs/superpowers/specs/2026-12-25-masked-attachments-design.md). */
export type MaskedAttachment = {
  readonly kind: 'masked';
  readonly of: AttachmentKind;
  readonly id: AttachmentID;
  readonly bytes: number;
  readonly state: AttachmentState;
};

export type ShownAttachment = Attachment | MaskedAttachment;

export type AttachmentDenialReason =
  | 'denylisted-extension'
  | 'denylisted-content'
  | 'unsafe-url'
  | 'fetch-failed'
  | 'already-attached'
  /** The stored object is not the size upload_attachment declared. */
  | 'size-mismatch'
  /** complete_attachment_upload found neither the multipart upload nor an object. */
  | 'upload-incomplete';

/** Which executable header `denylisted-content` matched. The reason code stays `denylisted-content`. */
export type ExecutableFormat = 'shebang' | 'pe' | 'elf' | 'mach-o';
