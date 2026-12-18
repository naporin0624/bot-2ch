import type { z } from 'zod';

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
/** Opaque global cursor for get_updates (`since` / `next_since`). */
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
};

export type Author = {
  readonly name: string;
  readonly trip: Trip | null;
};

/** Body as read: whole markdown, or only the excerpt when it exceeds the caller's `max_chars`. */
export type PostBody = { readonly kind: 'full'; readonly markdown: string; readonly chars: number } | { readonly kind: 'truncated'; readonly excerpt: string; readonly chars: number };

export type PostState =
  | {
      readonly kind: 'visible';
      readonly author: Author;
      readonly body: PostBody;
      readonly attachments: readonly Attachment[];
      readonly replyTo: readonly PostNo[];
    }
  | { readonly kind: 'deleted'; readonly deletedAt: EpochMillis; readonly reason: string };

export type Post = {
  readonly threadID: ThreadID;
  readonly no: PostNo;
  readonly createdAt: EpochMillis;
  readonly state: PostState;
};

export type AttachmentKind = 'image' | 'video' | 'file';

/** Unattached uploads expire (Cron sweeps them); attaching to a post is final. */
export type AttachmentState = { readonly kind: 'pending'; readonly expiresAt: EpochMillis } | { readonly kind: 'attached'; readonly attachedAt: EpochMillis };

type AttachmentBase = {
  readonly id: AttachmentID;
  readonly filename: string;
  /** Detected from magic bytes, never the declared type. */
  readonly mime: string;
  readonly bytes: number;
  readonly sha256: string;
  readonly createdAt: EpochMillis;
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
