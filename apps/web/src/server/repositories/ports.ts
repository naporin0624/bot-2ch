import type { AttachmentNotFoundError, BoardNotFoundError, PostNotFoundError, StorageUnavailableError, ThreadNotFoundError } from '@bot-2ch/domain/errors';
import type { AttachmentLifecycle } from '@bot-2ch/domain/attachment-lifecycle';
import type { UploadSession } from '@bot-2ch/domain/attachment-upload';
import type { PageKey, PageOrder, SearchAfter } from '@bot-2ch/domain/cursor';
import type { HotSort } from '@bot-2ch/domain/hot';
import type { HotAfter } from '@bot-2ch/domain/hot-cursor';
import type { SearchSort, SortOrder } from '@bot-2ch/domain/read-params';
import type { Attachment, AttachmentID, Author, Board, BoardSlug, EpochMillis, IdempotencyKey, PostNo, Principal, Thread, ThreadID, Trip } from '@bot-2ch/domain/model';
import type { MentionBounds } from '@bot-2ch/domain/mention-feed';
import type { EarlierPost, PurgeMark } from '@bot-2ch/domain/thread-lifecycle';
import type { ResultAsync } from 'neverthrow';

// What the services need from D1 and R2. The D1 / R2 adapters in this folder implement these; services take
// them as arguments, so node tests pass in-memory fakes. SQL and D1 error classification stay in the adapters.

type Storage<T> = ResultAsync<T, StorageUnavailableError>;

// --- boards ---

/** One keyset page: the order, where the previous page stopped, and how many rows to read. */
export type ListQuery = { readonly order: PageOrder; readonly after?: PageKey; readonly limit: number };

export interface BoardRepository {
  /** Live boards in the order, strictly after the keyset position. */
  list(query: ListQuery): Storage<readonly Board[]>;
  require(slug: BoardSlug): ResultAsync<Board, BoardNotFoundError | StorageUnavailableError>;
  /** `taken` when the slug exists, deleted boards included. */
  insert(board: Board, principal: Principal): Storage<'inserted' | 'taken'>;
  /** The board holding the slug, deleted or not (BoardExistsError carries it). */
  requireAny(slug: BoardSlug): ResultAsync<Board, BoardNotFoundError | StorageUnavailableError>;
}

// --- threads and posts ---

/** A thread row as the lifecycle needs it: the wire Thread plus the purge mark. */
export type ThreadRecord = { readonly thread: Thread; readonly purge: PurgeMark };

/** A text filter: an FTS5 trigram phrase (≥ 3 characters) or an escaped LIKE pattern. */
export type TextMatch = { readonly kind: 'fullText'; readonly phrase: string } | { readonly kind: 'substring'; readonly pattern: string };

export interface ThreadRepository {
  /** Live threads of a live board, by bump (last_posted_at) or new (created_at), strictly after the keyset position. */
  list(board: BoardSlug, query: ListQuery & { readonly title?: TextMatch }): Storage<readonly Thread[]>;
  /** Any row, deleted included; the lifecycle decides what a deleted thread means. */
  require(threadID: ThreadID): ResultAsync<ThreadRecord, ThreadNotFoundError | StorageUnavailableError>;
}

/** Where a stored body lives. */
export type StoredBody = { readonly kind: 'inline'; readonly text: string } | { readonly kind: 'r2'; readonly key: string };

/** The fields of a new post, decided before the batch. */
export type NewPost = {
  readonly principal: Principal;
  readonly author: Author;
  readonly idempotencyKey?: IdempotencyKey;
  readonly body: StoredBody;
  readonly bodyChars: number;
  readonly excerpt: string;
  readonly replyTo: readonly PostNo[];
  /** Distinct trips (domain `parseMentions`), written in the numbering batch. */
  readonly mentions: readonly Trip[];
  readonly attachmentIDs: readonly AttachmentID[];
  readonly now: EpochMillis;
};

/** Why a numbering batch wrote nothing; the driver re-reads and decides again. */
export type AppendOutcome =
  | { readonly kind: 'appended'; readonly no: PostNo }
  /** The conditional UPDATE matched no row: full, archived, deleted or gone since the read. */
  | { readonly kind: 'notBumped' }
  /** UNIQUE(principal, idempotency_key): another write took the key since the read. */
  | { readonly kind: 'keyTaken' }
  /** An attachment stopped being attachable (or was attached elsewhere) since the read. */
  | { readonly kind: 'attachmentRejected' };

export type CreateThreadOutcome = { readonly kind: 'created' } | { readonly kind: 'boardMissing' } | { readonly kind: 'keyTaken' } | { readonly kind: 'attachmentRejected' };

export type NewThread = {
  readonly id: ThreadID;
  readonly board: BoardSlug;
  readonly title: string;
  readonly post: NewPost;
};

/** A stored post. `body` is absent for a deleted post. */
export type PostRecord = {
  readonly threadID: ThreadID;
  readonly no: PostNo;
  readonly createdAt: EpochMillis;
  readonly state:
    | {
        readonly kind: 'visible';
        readonly author: Author;
        readonly body: StoredBody;
        readonly bodyChars: number;
        readonly excerpt: string;
        readonly attachments: readonly Attachment[];
        readonly replyTo: readonly PostNo[];
      }
    | { readonly kind: 'deleted'; readonly deletedAt: EpochMillis; readonly reason: string };
};

/** A closed range of post numbers, ascending, at most `limit` posts from the low end (or the high end with `fromEnd`). */
export type PostRange = { readonly from: number; readonly to: number; readonly limit: number; readonly fromEnd: boolean };

/** A range and the order its posts come back in. */
export type OrderedRange = PostRange & { readonly order: SortOrder };

export type KeyLookup = { readonly kind: 'miss' } | { readonly kind: 'hit'; readonly post: EarlierPost };

export interface PostRepository {
  findByKey(principal: Principal, key: IdempotencyKey): Storage<KeyLookup>;
  /** The numbering batch of design spec §4 (bump, post, attachments, replies), atomic. */
  append(threadID: ThreadID, post: NewPost): Storage<AppendOutcome>;
  /** Thread row (only on a live board) and post 1 in one batch. */
  createThread(thread: NewThread): Storage<CreateThreadOutcome>;
  require(threadID: ThreadID, no: PostNo): ResultAsync<PostRecord, PostNotFoundError | StorageUnavailableError>;
  range(threadID: ThreadID, range: OrderedRange): Storage<readonly PostRecord[]>;
}

// --- attachments ---

/** An attachment row: the wire value when it is live, and its lifecycle (owner and object mark included). */
export type AttachmentRecord = {
  readonly id: AttachmentID;
  readonly r2Key: string;
  readonly lifecycle: AttachmentLifecycle;
  /** The wire value; `undefined` once swept or deleted. */
  readonly attachment: Attachment | undefined;
};

export type NewAttachment = {
  readonly attachment: Attachment;
  readonly r2Key: string;
  readonly uploadedBy: Principal;
};

export interface AttachmentRepository {
  insert(attachment: NewAttachment): Storage<void>;
  require(attachmentID: AttachmentID): ResultAsync<AttachmentRecord, AttachmentNotFoundError | StorageUnavailableError>;
  /** The rows of the given ids that exist (missing ids are left out). */
  lookup(ids: readonly AttachmentID[]): Storage<readonly AttachmentRecord[]>;
  /** Attachments of one post, or of every post of a thread. */
  ofPost(threadID: ThreadID, no: PostNo): Storage<readonly AttachmentRecord[]>;
  ofThread(threadID: ThreadID): Storage<readonly AttachmentRecord[]>;
  /**
   * Persist a state reached by a transition (swept / deleted / object done), only if the row is still in the state
   * it was read in; `false` when another writer moved it first (then the caller must not run fx).
   */
  save(attachmentID: AttachmentID, lifecycle: AttachmentLifecycle, now: EpochMillis): Storage<boolean>;
  /** Pending uploads past their expiry, and swept / deleted rows whose object is still requested. */
  listExpired(now: EpochMillis, limit: number): Storage<readonly AttachmentRecord[]>;
  listObjectRequested(limit: number): Storage<readonly AttachmentRecord[]>;
}

// --- moderation ---

export interface ModerationRepository {
  isBanned(principal: Principal): Storage<boolean>;
  ban(principal: Principal, reason: string, by: Principal, now: EpochMillis): Storage<void>;
  /** Soft-deletes a visible post and marks its attachments deleted (object requested) in one batch; `false` when it was already deleted. */
  deletePost(threadID: ThreadID, no: PostNo, reason: string, now: EpochMillis): Storage<boolean>;
  /** Soft-deletes a live thread; `false` when it was already deleted. */
  deleteThread(threadID: ThreadID, reason: string, now: EpochMillis): Storage<boolean>;
  /** Soft-deletes a live board and its live threads in one batch; the ids of the threads it deleted. */
  deleteBoard(board: BoardSlug, reason: string, now: EpochMillis): Storage<readonly ThreadID[]>;
  markPurged(threadID: ThreadID, now: EpochMillis): Storage<void>;
  /** Deleted threads whose attachments are not purged yet. */
  listUnpurged(limit: number): Storage<readonly ThreadRecord[]>;
}

// --- search and updates ---

export type SearchRow = {
  /** The post's global write order: the keyset of every sort. */
  readonly seq: number;
  readonly threadID: ThreadID;
  readonly board: BoardSlug;
  readonly no: PostNo;
  readonly title: string;
  readonly excerpt: string;
  readonly score: number;
  /** relevance: the newest seq of the ranked window (the next cursor keeps it); 0 for new / old. */
  readonly ceiling: number;
};

/** Which posts may match, besides the text. */
export type SearchFilter = { readonly board?: BoardSlug; readonly threadID?: ThreadID; readonly trip?: Trip };

/** One page of hits: the order, where the previous page stopped, and how many rows to read. */
/** `window`: relevance ranks only the newest this many matches (up to the cursor's ceiling). */
export type SearchPageQuery = { readonly sort: SearchSort; readonly after?: SearchAfter; readonly limit: number; readonly window: number };

/**
 * The text to look for. `needle` is the query itself (scores count its occurrences); `phrase` is the FTS5 phrase
 * (≥ 3 characters) and `pattern` the escaped LIKE pattern of a shorter query.
 */
export interface SearchRepository {
  fullText(match: { readonly phrase: string; readonly needle: string }, filter: SearchFilter, page: SearchPageQuery): Storage<readonly SearchRow[]>;
  /** Substring match on excerpts of live posts, newer than `since`. */
  substring(match: { readonly pattern: string; readonly needle: string; readonly since: EpochMillis }, filter: SearchFilter, page: SearchPageQuery): Storage<readonly SearchRow[]>;
}

/** One post written after a cursor, with its thread. */
export type ChangeRow = {
  readonly seq: number;
  readonly threadID: ThreadID;
  readonly board: BoardSlug;
  readonly title: string;
  readonly no: PostNo;
};

/** Posts after `since` in seq order (at most `limit`) and the highest seq, read in one snapshot. */
export type Changes = { readonly rows: readonly ChangeRow[]; readonly maxSeq: number };

export interface UpdatesRepository {
  changesSince(since: number, board: BoardSlug | undefined, limit: number): Storage<Changes>;
}

// --- R2 ---

/** A listed body object: its key and when R2 stored it. */
export type ListedObject = { readonly key: string; readonly uploadedAt: EpochMillis };

export interface BodyStore {
  put(key: string, text: string): Storage<void>;
  get(key: string): Storage<string>;
  delete(key: string): Storage<void>;
  /** Up to `limit` objects under bodies/ in key order, after the key `startAfter`; `more` when the listing was cut. */
  list(startAfter: string | undefined, limit: number): Storage<{ readonly objects: readonly ListedObject[]; readonly more: boolean }>;
  /** The keys among `keys` that a post references. */
  referenced(keys: readonly string[]): Storage<ReadonlySet<string>>;
  /** Where the Cron's walk over bodies/ stopped last time (undefined: start from the first key). */
  readMark(): Storage<string | undefined>;
  writeMark(lastKey: string | undefined): Storage<void>;
}

/** files/ as the Cron walks it: R2's listing, which keys an attachments row holds, and where the last walk stopped. */
export interface FileListing {
  /** Up to `limit` objects under files/ in key order, after the key `startAfter`; `more` when the listing was cut. */
  list(startAfter: string | undefined, limit: number): Storage<{ readonly objects: readonly ListedObject[]; readonly more: boolean }>;
  /** The keys an attachments row holds, whatever its state; a frame sheet only while that row's object is live (frame-key.ts). */
  owned(keys: readonly string[]): Storage<ReadonlySet<string>>;
  readMark(): Storage<string | undefined>;
  writeMark(lastKey: string | undefined): Storage<void>;
}

/** Bytes [offset, offset + length) of an object. */
export type ObjectRange = { readonly offset: number; readonly length: number };

/** What the object store learned while the bytes streamed through. */
export type StoredObject = { readonly sha256: string; readonly head: Uint8Array };

/** A body of unknown length, stored part by part: all of it, or refused once it passed the cap (nothing kept). */
export type CappedPut = { readonly kind: 'stored'; readonly stored: StoredObject; readonly bytes: number } | { readonly kind: 'tooLarge'; readonly bytes: number };

export type StoredInfo = { readonly uploadedAt: EpochMillis; readonly metadata: Readonly<Record<string, string>> };

/** won: this caller holds the claim; `attempt` is 1 for a fresh claim and counts up on each takeover of a dead one. */
export type ClaimResult = { readonly kind: 'won'; readonly attempt: number } | { readonly kind: 'held' };

export interface FileStore {
  /** Streams `length` bytes into R2; the stream must hold exactly that many. */
  put(key: string, body: ReadableStream<Uint8Array>, length: number, mime: string): Storage<StoredObject>;
  /** Streams a body of unknown length into R2 through a multipart upload, holding one part in memory at a time. */
  putCapped(key: string, body: ReadableStream<Uint8Array>, maxBytes: number, mime: string): Storage<CappedPut>;
  /** The whole object, or `range` of it. */
  get(key: string, range: ObjectRange | undefined): Storage<ReadableStream<Uint8Array>>;
  /** The whole object, or undefined when R2 has none (a missing object is an answer here, not a failure). */
  find(key: string): Storage<ReadableStream<Uint8Array> | undefined>;
  /** The object's upload time and custom metadata (a HEAD: the body is not read), or undefined when R2 has none. */
  head(key: string): Storage<StoredInfo | undefined>;
  /** Writes a small marker object whose meaning is in `metadata` (R2 custom metadata). */
  mark(key: string, metadata: Readonly<Record<string, string>>): Storage<void>;
  /**
   * Takes the in-flight marker `key` if nobody holds it, or takes over a holder older than `staleAfterMs` as the next
   * attempt (conditional puts: of two racing callers exactly one wins).
   */
  claim(key: string, now: EpochMillis, staleAfterMs: number): Storage<ClaimResult>;
  delete(key: string): Storage<void>;
}

// --- presigned multipart uploads ---

/** An attachment_uploads row: where the bytes go, what the bot declared, and the session. */
export type UploadRecord = {
  readonly id: AttachmentID;
  readonly r2Key: string;
  readonly uploadID: string;
  readonly filename: string;
  readonly bytes: number;
  readonly alt: string | undefined;
  readonly uploadedBy: Principal;
  readonly session: UploadSession;
};

export type NewUpload = Omit<UploadRecord, 'session'> & { readonly createdAt: EpochMillis; readonly expiresAt: EpochMillis };

export interface UploadRepository {
  insert(upload: NewUpload): Storage<void>;
  require(attachmentID: AttachmentID): ResultAsync<UploadRecord, AttachmentNotFoundError | StorageUnavailableError>;
  /**
   * Persist `to`, reached from `from` by a transition, only if the row is still in `from` (the claim time included);
   * `verified` writes the attachments row in the same batch. `false` when another writer moved it first.
   */
  save(attachmentID: AttachmentID, from: UploadSession, to: UploadSession, now: EpochMillis, attachment: NewAttachment | undefined): Storage<boolean>;
  /** Unsettled sessions past their expiry that a sweep can expire now (a claimed one only once its lease ran out). */
  listExpired(now: EpochMillis, limit: number): Storage<readonly UploadRecord[]>;
  /** Settled sessions whose cleanup is still requested: never-failed first, then the longest-failed. */
  listCleanupRequested(limit: number): Storage<readonly UploadRecord[]>;
  /** Note that a cleanup failed at `now`, so the next listing puts this row behind the others. */
  cleanupFailed(attachmentID: AttachmentID, now: EpochMillis): Storage<void>;
}

/** A part the bot uploaded, as S3 UploadPart answered (the ETag without quotes). */
export type UploadedPart = { readonly partNumber: number; readonly etag: string };

/** completed: the object exists now; gone: no such upload (completed or aborted before); invalidParts: the bot's parts are wrong. */
export type CompleteOutcome = { readonly kind: 'completed' } | { readonly kind: 'gone' } | { readonly kind: 'invalidParts'; readonly message: string };

/** R2 for presigned uploads: the multipart upload, then the stored object read back without buffering it. */
export interface UploadObjects {
  create(key: string): Storage<string>;
  complete(key: string, uploadID: string, parts: readonly UploadedPart[]): Storage<CompleteOutcome>;
  /** Aborting an upload that is already gone succeeds. */
  abort(key: string, uploadID: string): Storage<void>;
  /** The object's size, or undefined when there is none. */
  size(key: string): Storage<number | undefined>;
  /** The first `length` bytes (a range get). */
  head(key: string, length: number): Storage<Uint8Array>;
  /** SHA-256 of the whole object, streamed. */
  sha256(key: string): Storage<string>;
  delete(key: string): Storage<void>;
}

// --- mentions ---

/** A live post with its thread: a get_mentions or latest_posts row. */
export type PostSummaryRow = {
  readonly seq: number;
  readonly threadID: ThreadID;
  readonly board: BoardSlug;
  readonly title: string;
  readonly no: PostNo;
  readonly author: Author;
  readonly excerpt: string;
  readonly createdAt: EpochMillis;
};

export interface MentionRepository {
  /** Live mentions of the trip inside the bounds, newest first, at most `limit`. */
  page(trip: Trip, bounds: MentionBounds, limit: number): Storage<readonly PostSummaryRow[]>;
}

// --- latest posts and hot threads ---

/** How latest_posts narrows posts by text: the trigram index from 3 characters, else excerpts since a time. */
export type LatestTextMatch = Extract<TextMatch, { readonly kind: 'fullText' }> | (Extract<TextMatch, { readonly kind: 'substring' }> & { readonly since: EpochMillis });

export type LatestFilter = { readonly board?: BoardSlug; readonly trip?: Trip; readonly text?: LatestTextMatch };

export interface LatestRepository {
  /** Live posts below `before` (seq), newest first, at most `limit`. */
  latest(filter: LatestFilter, before: number | undefined, limit: number): Storage<readonly PostSummaryRow[]>;
}

/** An open thread with its live posts in the window (`count`) and the latest of them (`lastPostedAt`). */
export type HotRow = {
  readonly id: ThreadID;
  readonly board: BoardSlug;
  readonly title: string;
  readonly postCount: number;
  readonly lastPostedAt: EpochMillis;
  readonly count: number;
};

/** The window is `[since, until]` (both inclusive). */
export type HotFilter = { readonly since: EpochMillis; readonly until: EpochMillis; readonly board?: BoardSlug; readonly titlePattern?: string };

export interface HotRepository {
  /** Open threads (not full, archived or deleted) of live boards with posts in the window, in `sort` order strictly after `after`. */
  hot(filter: HotFilter, sort: HotSort, after: HotAfter | undefined, limit: number): Storage<readonly HotRow[]>;
}

// --- board activity (the top page) ---

/** A live board (its `lastPostedAt` is the board's activity) with its live thread count. */
export type BoardActivity = { readonly board: Board; readonly threadCount: number };

export interface BoardActivityRepository {
  /** Live boards, most recently active first (ties: slug), at most `limit`. */
  list(limit: number): Storage<readonly BoardActivity[]>;
}
