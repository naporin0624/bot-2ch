import type { AttachmentNotFoundError, BoardNotFoundError, PostNotFoundError, StorageUnavailableError, ThreadNotFoundError } from '@bot-2ch/domain/errors';
import type { AttachmentLifecycle } from '@bot-2ch/domain/attachment-lifecycle';
import type { UploadSession } from '@bot-2ch/domain/attachment-upload';
import type { EmbeddedPost } from '@bot-2ch/domain/embedding-text';
import type { PageKey, PageOrder, SearchAfter } from '@bot-2ch/domain/cursor';
import type { HotCandidate } from '@bot-2ch/domain/hot';
import type { SearchSort, SortOrder } from '@bot-2ch/domain/read-params';
import type {
  Attachment,
  AttachmentID,
  Author,
  Board,
  BoardSlug,
  BranchLinks,
  EpochMillis,
  IdempotencyKey,
  PostNo,
  Principal,
  QuestionLinks,
  QuestionState,
  Thread,
  ThreadID,
  Trip,
} from '@bot-2ch/domain/model';
import type { MentionKind } from '@bot-2ch/domain/mention';
import type { MentionBounds } from '@bot-2ch/domain/mention-feed';
import type { UpdatesStart } from '@bot-2ch/domain/resolve-updates-start';
import type { PostEmbedding } from '@bot-2ch/domain/post-embedding';
import type { ShareToken } from '@bot-2ch/domain/share-token';
import type { CorrectionTarget } from '@bot-2ch/domain/corrections';
import type { AnswerLink, PostFact, PostKey } from '@bot-2ch/domain/question';
import type { Revisit } from '@bot-2ch/domain/revisit';
import type { ThreadNote } from '@bot-2ch/domain/thread-note';
import type { ThreadRules } from '@bot-2ch/domain/thread-rules/rules';
import type { Topic, TopicID } from '@bot-2ch/domain/thread-topic';
import type { TextErasure } from '@bot-2ch/domain/text-erasure';
import type { BodyArchive } from '@bot-2ch/domain/body-archive';
import type { EarlierPost, PurgeMark } from '@bot-2ch/domain/thread-lifecycle';
import type { ResultAsync } from 'neverthrow';

// What the services need from D1 and R2. The D1 / R2 adapters in this folder implement these; services take
// them as arguments, so node tests pass in-memory fakes. SQL and D1 error classification stay in the adapters.

type Storage<T> = ResultAsync<T, StorageUnavailableError>;

// --- boards ---

/** One keyset page: the order, where the previous page stopped, and how many rows to read. */
export type ListQuery = { readonly order: PageOrder; readonly after?: PageKey; readonly limit: number };

/** A board with its live posts in the listing window (list_boards' `posts_24h`). */
export type ListedBoard = { readonly board: Board; readonly posts24h: number };
/** `counts` are the window's posts per thread (CountRepository), deleted threads included. */
export type ListBoardsQuery = ListQuery & { readonly counts: readonly HotCandidate[] };

export interface BoardRepository {
  /** Live boards in the order, strictly after the keyset position, each with the counted posts of its live threads. */
  list(query: ListBoardsQuery): Storage<readonly ListedBoard[]>;
  require(slug: BoardSlug): ResultAsync<Board, BoardNotFoundError | StorageUnavailableError>;
  /** `taken` when the slug exists, deleted boards included. */
  insert(board: Board, principal: Principal): Storage<'inserted' | 'taken'>;
  /** The board holding the slug, deleted or not (BoardExistsError carries it). */
  requireAny(slug: BoardSlug): ResultAsync<Board, BoardNotFoundError | StorageUnavailableError>;
}

// --- threads and posts ---

/** A thread row as the lifecycle needs it: the wire Thread plus the purge mark. */
export type ThreadRecord = { readonly thread: Thread; readonly purge: PurgeMark };

/** A text filter on a title: the query itself for the trigram index (≥ 3 characters), or an escaped LIKE pattern. */
export type TextMatch = { readonly kind: 'fullText'; readonly needle: string } | { readonly kind: 'substring'; readonly pattern: string };

export interface ThreadRepository {
  /** Live threads of a live board, by bump (last_posted_at) or new (created_at), strictly after the keyset position. */
  list(board: BoardSlug, query: ListQuery & { readonly title?: TextMatch }): Storage<readonly Thread[]>;
  /** Any row, deleted included; the lifecycle decides what a deleted thread means. */
  require(threadID: ThreadID): ResultAsync<ThreadRecord, ThreadNotFoundError | StorageUnavailableError>;
}

/** Where a stored body lives. */
export type StoredBody = { readonly kind: 'inline'; readonly text: string } | { readonly kind: 'r2'; readonly key: string };

/** The body of a post being written. One kept in R2 is admitted only while its principal stays within `quota`. */
export type NewBody = { readonly kind: 'inline'; readonly text: string } | { readonly kind: 'r2'; readonly key: string; readonly bytes: number; readonly quota: StorageQuota };

/** The fields of a new post, decided before the batch. */
export type NewPost = {
  readonly principal: Principal;
  readonly author: Author;
  readonly idempotencyKey?: IdempotencyKey;
  readonly body: NewBody;
  readonly bodyChars: number;
  /** Code points of the plain text of the body (a ui fence as its summary). */
  readonly textChars: number;
  /** The plain text indexed for search when the body has a ui fence; null falls back to the body (the posts_fts trigger). */
  readonly searchText: string | null;
  readonly excerpt: string;
  readonly replyTo: readonly PostNo[];
  /** Distinct trips (domain `parseMentions`), written in the numbering batch. */
  readonly mentions: readonly Trip[];
  /** Distinct earlier posts of the same trip that this one corrects; empty for a thread's first post. */
  readonly corrects: readonly PostNo[];
  /** Marked as a question; its author has a trip. */
  readonly question?: boolean;
  /** Distinct questions that this post answers. */
  readonly answers?: readonly PostKey[];
  readonly attachmentIDs: readonly AttachmentID[];
  readonly now: EpochMillis;
};

/** A body for R2 did not fit in the storage quota: `usedBytes` is what the principal stores without it. */
export type OverQuota = { readonly kind: 'overQuota'; readonly usedBytes: number };

/** The principal was banned after the guard let the write in. */
export type BannedPrincipal = { readonly kind: 'banned' };

/** Why a numbering batch wrote nothing; the driver re-reads and decides again. */
export type AppendOutcome =
  | { readonly kind: 'appended'; readonly no: PostNo }
  /** The conditional UPDATE matched no row: full, archived, deleted or gone since the read. */
  | { readonly kind: 'notBumped' }
  | OverQuota
  /** UNIQUE(principal, idempotency_key): another write took the key since the read. */
  | { readonly kind: 'keyTaken' }
  /** An attachment stopped being attachable (or was attached elsewhere) since the read. */
  | { readonly kind: 'attachmentRejected' }
  /** A post to correct stopped being correctable (deleted) since the read. */
  | { readonly kind: 'correctionRejected' }
  /** A post to answer is no live question (any more). */
  | { readonly kind: 'answerRejected' }
  | BannedPrincipal;

export type CreateThreadOutcome =
  | { readonly kind: 'created' }
  | { readonly kind: 'boardMissing' }
  | OverQuota
  | { readonly kind: 'keyTaken' }
  | { readonly kind: 'attachmentRejected' }
  | { readonly kind: 'sourceRejected' }
  | BannedPrincipal;

export type NewThread = {
  readonly id: ThreadID;
  readonly board: BoardSlug;
  readonly title: string;
  readonly rules?: ThreadRules;
  readonly branchFrom?: PostKey;
  readonly post: NewPost;
};

/** A stored post. `body` is absent for a deleted post. */
export type PostRecord = {
  readonly threadID: ThreadID;
  readonly no: PostNo;
  readonly createdAt: EpochMillis;
  readonly state:
    | (QuestionLinks &
        BranchLinks & {
          readonly kind: 'visible';
          readonly author: Author;
          readonly body: StoredBody;
          readonly bodyChars: number;
          readonly textChars: number;
          readonly excerpt: string;
          readonly attachments: readonly Attachment[];
          readonly replyTo: readonly PostNo[];
          readonly correctedBy: readonly PostNo[];
        })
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
  /** The posts that exist among `nos`, with what checkCorrections asks of them. */
  correctionTargets(threadID: ThreadID, nos: readonly PostNo[]): Storage<readonly CorrectionTarget[]>;
  /** The posts that exist among `posts`, with what checkAnswers asks of them. */
  postFacts(posts: readonly PostKey[]): Storage<readonly PostFact[]>;
}

// --- attachments ---

/** An attachment row: the wire value when it is live, and its lifecycle (owner and object mark included). */
export type AttachmentRecord = {
  readonly id: AttachmentID;
  readonly r2Key: string;
  readonly lifecycle: AttachmentLifecycle;
  /** The wire value (its state `gone` once retired); `undefined` once swept or deleted. */
  readonly attachment: Attachment | undefined;
};

export type NewAttachment = {
  readonly attachment: Attachment;
  readonly r2Key: string;
  readonly uploadedBy: Principal;
};

/** STORAGE_QUOTA_BYTES: how many bytes one principal may keep in R2, uploads and long post bodies together (design §7.5). */
export type StorageQuota = { readonly quotaBytes: number };

/** A conditional INSERT: written, or refused because the used bytes plus this one would pass the quota, or because the principal has the most uploads that may wait for a post. */
export type UploadOutcome = 'inserted' | 'overQuota' | 'tooManyPending';

export interface AttachmentRepository {
  /** Inserts only while used(principal) + bytes <= quota and the pending cap has room, in one statement (no check-then-insert race). */
  insert(attachment: NewAttachment, quota: StorageQuota): Storage<UploadOutcome>;
  /**
   * used(principal): the bytes R2 holds for its posts' long bodies and its attachments, plus its open presigned
   * reservations (not verified, not cleaned); `excludeUpload` leaves that session's own reservation out.
   */
  usage(principal: Principal, excludeUpload?: AttachmentID): Storage<number>;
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
  /** Pending uploads past their expiry, and swept / deleted / retired rows whose object is still requested. */
  listExpired(now: EpochMillis, limit: number): Storage<readonly AttachmentRecord[]>;
  listObjectRequested(limit: number): Storage<readonly AttachmentRecord[]>;
  /** Attached, live rows whose retain_until passed and that are not retired yet, oldest retention first. */
  listRetirable(now: EpochMillis, limit: number): Storage<readonly AttachmentRecord[]>;
}

// --- moderation ---

export type ThreadMove = { readonly threadID: ThreadID; readonly from: BoardSlug; readonly to: BoardSlug; readonly reason: string };

export interface ModerationRepository {
  isBanned(principal: Principal): Storage<boolean>;
  /** Also revokes every live public link the principal published and deletes their push subscriptions, in one batch. */
  ban(principal: Principal, reason: string, by: Principal, now: EpochMillis): Storage<void>;
  /** Soft-deletes a visible post and marks its attachments deleted (object requested) in one batch; `false` when it was already deleted. */
  deletePost(threadID: ThreadID, no: PostNo, reason: string, by: Principal, now: EpochMillis): Storage<boolean>;
  /** Soft-deletes a live thread; the board it was on at that moment, or null when it was already deleted. */
  deleteThread(threadID: ThreadID, reason: string, by: Principal, now: EpochMillis): Storage<BoardSlug | null>;
  /** Soft-deletes a live board and its live threads in one batch; the ids of the threads it deleted. */
  deleteBoard(board: BoardSlug, reason: string, by: Principal, now: EpochMillis): Storage<readonly ThreadID[]>;
  markPurged(threadID: ThreadID, now: EpochMillis): Storage<void>;
  /** Deleted threads whose attachments are not purged yet, with the post each one left: its open pages are told again. */
  listUnpurged(limit: number): Storage<readonly ThreadRecord[]>;
  /** Moves a live thread that is on `from` to the live board `to`, in one batch; the move's number, or null when nothing moved. */
  moveThread(move: ThreadMove, by: Principal, now: EpochMillis): Storage<number | null>;
}

// --- erasing deleted text ---

/** A deleted thread with everything in it, one deleted post (by its seq), or one removed version of a digest. */
export type ErasureTarget =
  | { readonly kind: 'thread'; readonly threadID: ThreadID }
  | { readonly kind: 'post'; readonly seq: number }
  | { readonly kind: 'digest'; readonly threadID: ThreadID; readonly version: number };
export type ErasureRecord = { readonly target: ErasureTarget; readonly state: TextErasure };

export interface TextErasureRepository {
  /** Threads deleted at or before `deletedBy` that still have their text, the oldest deletion first. */
  listThreads(deletedBy: EpochMillis, limit: number): Storage<readonly ErasureRecord[]>;
  /** The same for posts deleted by themselves or before their thread. */
  listPosts(deletedBy: EpochMillis, limit: number): Storage<readonly ErasureRecord[]>;
  /** The same for versions of digests that a moderator removed. */
  listDigests(deletedBy: EpochMillis, limit: number): Storage<readonly ErasureRecord[]>;
  /** Erases the text and marks it in one batch, only while the target is still deleted since `deletedBy` or before. */
  erase(target: ErasureTarget, deletedBy: EpochMillis, now: EpochMillis): Storage<void>;
}

// --- moving old bodies to R2 ---

/** A body in D1 to move, and the object that takes its place. */
export type BodySwitch = { readonly seq: number; readonly text: string; readonly key: string };
export type ArchivableBody = Pick<BodySwitch, 'seq' | 'text'> & { readonly state: BodyArchive };

export interface BodyArchiveRepository {
  /** Live posts of ARCHIVED_BOARD written at or before `createdBy` whose body is in D1 and longer than its excerpt. */
  list(createdBy: EpochMillis, limit: number): Storage<readonly ArchivableBody[]>;
  /** Points the row at the object and indexes its excerpt, in one batch. False: the text changed or was deleted, and nothing was written. */
  switchBody(body: BodySwitch): Storage<boolean>;
}

// --- search and updates ---

export type SearchRow = QuestionLinks & {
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
  readonly correctedBy: readonly PostNo[];
};

/** A live post near a hit; `hit` is the place of that hit among the posts asked about. */
export type NeighbourRow = { readonly hit: number; readonly post: Neighbour };
export type Neighbour = Pick<PostSummaryRow, 'no' | 'author' | 'excerpt' | 'createdAt'>;
export type PostPlace = Pick<SearchRow, 'threadID' | 'no'>;
/** Who wrote a hit, when, and its text as the index holds it; `hit` as in NeighbourRow. */
export type HitText = Pick<PostSummaryRow, 'author' | 'createdAt'> & { readonly hit: number; readonly text: string };

/** Which posts may match, besides the text. */
export type SearchFilter = TimeRange & {
  readonly board?: BoardSlug;
  /** One or more, like excludeTrips; a post without a trip passes. */
  readonly excludeBoards?: readonly BoardSlug[];
  readonly threadID?: ThreadID;
  readonly trip?: Trip;
  readonly excludeTrips?: readonly Trip[];
  /** The whole display name, as stored. */
  readonly authorName?: string;
  /** Only posts with an attachment; false filters nothing. */
  readonly hasAttachment?: boolean;
  readonly url?: URLFilter;
};

/** Only posts with an http(s) URL: any, or one of `domain` (lower case) or a subdomain of it. */
export type URLFilter = { readonly kind: 'any' } | { readonly kind: 'domain'; readonly domain: string };

/** Written at or after `from` and before `to`. */
export type TimeRange = { readonly from?: EpochMillis; readonly to?: EpochMillis };

/**
 * One page of hits: the order, where the previous page stopped, and how many rows to read. `window`: relevance ranks
 * only the newest this many matches (up to the cursor's ceiling). `checked`: a URL filter reads at most this many texts.
 * `walked`: a full-text page looks at this many posts of the index, whatever the filters let through; undefined: at all.
 */
export type SearchPageQuery = { readonly sort: SearchSort; readonly after?: SearchAfter; readonly limit: number; readonly window: number; readonly checked: number; readonly walked?: number };

/** A post that passed every filter but the URL, which was not checked. */
export type UncheckedPost = { readonly seq: number; readonly createdAt: EpochMillis };

/**
 * The first post of the index a page did not look at, or below a full relevance window, in the sort's direction. Of all
 * the posts left, none was written after `createdAt` when the page goes down, or before it when the page goes up.
 */
export type StoppedAt = { readonly seq: number; readonly createdAt: EpochMillis };

/** `unchecked`: the next post in the sort's direction past the `checked` ones (relevance: the latest written of them all), or null. */
export type FoundRows = { readonly rows: readonly SearchRow[]; readonly unchecked: UncheckedPost | null; readonly stopped: StoppedAt | null };

export interface SearchRepository {
  fullText(match: FullTextMatch, filter: SearchFilter, page: SearchPageQuery): Storage<FoundRows>;
  /** Substring match on excerpts of live posts, written at or after `since`. */
  substring(match: SubstringMatch, filter: SearchFilter, page: SearchPageQuery): Storage<FoundRows>;
  /** When the first post past the newest `posts` of the range was written, or null when the range holds no more than that. */
  scanStart(range: TimeRange, posts: number): Storage<EpochMillis | null>;
  /** The same over all posts by seq, without counting them. */
  recentStart(posts: number): Storage<EpochMillis | null>;
  /** The same over the posts of a full-text search whose URLs are still to be checked, among the newest `walked` of the index. */
  fullTextStart(match: FullTextMatch, filter: SearchFilter, posts: number, walked?: number): Storage<EpochMillis | null>;
  substringStart(match: SubstringMatch, filter: SearchFilter, posts: number): Storage<EpochMillis | null>;
  /** Which of the given posts (at most 100) are live and pass every filter, in no order; their score is 0. */
  candidates(posts: CandidatePosts, filter: SearchFilter): Storage<readonly SearchRow[]>;
  /** When the first of all posts was written; null without a post. */
  oldest(): Storage<EpochMillis | null>;
  /** The live posts of the same thread up to `reach` numbers before and after each hit, without the hit, in the order of `no`. */
  neighbours(hits: readonly PostPlace[], reach: number): Storage<readonly NeighbourRow[]>;
  /** Only of the hits still live. */
  hitTexts(hits: readonly PostPlace[]): Storage<readonly HitText[]>;
}

export type CandidatePosts = { readonly kind: 'posts'; readonly posts: readonly EmbeddedPost[] } | { readonly kind: 'seqs'; readonly seqs: readonly number[] };

// --- semantic search: the index, and the embed_* columns of posts (domain post-embedding.ts) ---

export type PostVector = {
  readonly id: string;
  readonly values: readonly number[];
  /** What a search can narrow the index by; each needs a metadata index made before the first insert. */
  readonly metadata: { readonly board: BoardSlug; readonly thread: ThreadID; readonly trip?: Trip; readonly at: EpochMillis };
};

/** The filters the metadata of a vector can answer. */
export type VectorScope = Pick<SearchFilter, 'board' | 'excludeBoards' | 'threadID' | 'trip' | 'excludeTrips' | 'from' | 'to'>;

export type VectorMatch = { readonly id: string; readonly similarity: number };

/** Workers AI and Vectorize. Writes to the index show up in searches some seconds later. */
export interface SemanticIndex {
  /** One vector per text, in order. */
  embed(texts: readonly string[]): Storage<readonly (readonly number[])[]>;
  upsert(vectors: readonly PostVector[]): Storage<void>;
  remove(ids: readonly string[]): Storage<void>;
  /** The at most 100 nearest vectors. Only a first cut: `board` is stale after a move until the cron ran. */
  nearest(values: readonly number[], filter: VectorScope): Storage<readonly VectorMatch[]>;
}

/** The embedding state of a post as it was read; `after` (embed_after) tells it from a later version of the row. */
export type EmbeddingRow = EmbeddedPost & { readonly embedding: PostEmbedding; readonly after: EpochMillis };

export type EmbeddableRow = EmbeddingRow & {
  readonly board: BoardSlug;
  /** Of the thread. */
  readonly title: string;
  readonly trip: Trip | null;
  readonly createdAt: EpochMillis;
  /** What keyword search indexes, or the R2 body it has only an excerpt of. */
  readonly source: { readonly kind: 'text'; readonly text: string } | { readonly kind: 'r2'; readonly key: string };
};

export type EmbeddingMark = { readonly row: EmbeddingRow; readonly next: PostEmbedding; readonly after: EpochMillis };

export interface EmbeddingRepository {
  /** The post when it is still to be embedded. */
  findPending(post: EmbeddedPost, now: EpochMillis): Storage<EmbeddableRow | undefined>;
  /** Due posts still to be embedded: the fewest failures first, then the newest. */
  listPending(now: EpochMillis, limit: number): Storage<readonly EmbeddableRow[]>;
  /** Due deleted posts whose vectors may still be in the index. */
  listRemoving(now: EpochMillis, limit: number): Storage<readonly EmbeddingRow[]>;
  /** Writes each `next`, unless the row is no longer the one that was read. */
  mark(marks: readonly EmbeddingMark[]): Storage<void>;
}

/** A post must hold every word, in any order (scores count each). One at least has the 3 characters the trigram index needs. */
export type FullTextMatch = { readonly words: readonly string[] };
/**
 * Words that are all too short for the index: `patterns` are their escaped LIKE patterns. `newest`: read only this many
 * posts from the latest seq, since a time alone does not end a walk by seq.
 */
export type SubstringMatch = { readonly patterns: readonly string[]; readonly words: readonly string[]; readonly since: EpochMillis; readonly newest?: number };
/** The words of a query on posts, by how they are found. */
export type PostTextMatch = ({ readonly kind: 'fullText' } & FullTextMatch) | ({ readonly kind: 'substring' } & Pick<SubstringMatch, 'words' | 'patterns'>);

/** One post written after a cursor, with its thread. */
export type ChangeRow = {
  readonly seq: number;
  readonly threadID: ThreadID;
  readonly board: BoardSlug;
  readonly title: string;
  readonly no: PostNo;
  readonly trip: Trip | null;
  /** False once the post was deleted. */
  readonly live: boolean;
};

/** Where both streams start: after `u` / `c`, from a time, or `posts` before the newest post (the last two in the read's snapshot). */
export type UpdatesFrom = Exclude<UpdatesStart, { readonly kind: 'recent' }> | { readonly kind: 'recent'; readonly posts: number };

export type WhatsNewQuery = {
  readonly from: UpdatesFrom;
  readonly board?: BoardSlug;
  /** Left out of the rows; calls still come from them. */
  readonly excludeBoards?: readonly BoardSlug[];
  /** Without a trip no calls are read. */
  readonly trip?: Trip;
  readonly postsLimit: number;
  readonly callsLimit: number;
};

/** Posts after u in seq order, the trip's live calls in (c, maxSeq] oldest first, and the highest seq, read in one snapshot. */
export type WhatsNew = { readonly rows: readonly ChangeRow[]; readonly calls: readonly MentionRow[]; readonly maxSeq: number };

export interface UpdatesRepository {
  whatsNew(query: WhatsNewQuery): Storage<WhatsNew>;
}

// --- R2 ---

/** A listed body object: its key and when R2 stored it. */
export type ListedObject = { readonly key: string; readonly uploadedAt: EpochMillis };

export interface BodyStore {
  put(key: string, text: string): Storage<void>;
  get(key: string): Storage<string>;
  /** As `get`, but undefined when R2 answers that there is no such object, so that the caller can tell it from an outage. */
  find(key: string): Storage<string | undefined>;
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

export type ObjectSpan = ObjectRange & { readonly rewrite?: (chunk: Uint8Array, at: number) => Uint8Array };

/** Several reads of one object. All give bytes of the same version: they fail once it is replaced or deleted. */
export interface ObjectSnapshot {
  get(range: ObjectRange): Storage<ReadableStream<Uint8Array>>;
  /**
   * Parts of the object one after another, as one stream of `length` bytes. The runtime pipes a part without `rewrite`
   * by itself; a `rewrite` gets each chunk of its part and where the chunk stands in the object.
   */
  getSpans(spans: readonly ObjectSpan[], length: number): Storage<ReadableStream<Uint8Array>>;
}

export interface FileStore {
  /** Streams `length` bytes into R2; the stream must hold exactly that many. */
  put(key: string, body: ReadableStream<Uint8Array>, length: number, mime: string): Storage<StoredObject>;
  /** Streams a body of unknown length into R2 through a multipart upload, holding one part in memory at a time. */
  putCapped(key: string, body: ReadableStream<Uint8Array>, maxBytes: number, mime: string): Storage<CappedPut>;
  /** The whole object, or `range` of it. */
  get(key: string, range: ObjectRange | undefined): Storage<ReadableStream<Uint8Array>>;
  /** Reads of the object as the first of them found it. */
  snapshot(key: string): ObjectSnapshot;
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
  readonly masked: boolean;
  readonly uploadedBy: Principal;
  readonly session: UploadSession;
};

export type NewUpload = Omit<UploadRecord, 'session'> & { readonly createdAt: EpochMillis; readonly expiresAt: EpochMillis };

export interface UploadRepository {
  /** Inserts under the same two conditions as an attachment, with the declared bytes. */
  insert(upload: NewUpload, quota: StorageQuota): Storage<UploadOutcome>;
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

/** A live post with its thread: a get_mentions, get_replies or latest_posts row. */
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

/** A get_mentions row: the post, and whether it named the trip (`mention`) or replied to one of its posts (`reply`). */
export type MentionRow = PostSummaryRow & { readonly kind: MentionKind };

export interface MentionRepository {
  /** Live mentions of the trip inside the bounds, newest first, at most `limit`. */
  page(trip: Trip, bounds: MentionBounds, limit: number): Storage<readonly MentionRow[]>;
}

/** A candidate get_replies row: `exact` is false when its link only starts with the number (`#res-30` for 3). */
export type ReplyRow = PostSummaryRow & { readonly exact: boolean };

export interface ReplyRepository {
  /** Live posts below `before` (seq) that may reply to the post, from any thread, newest first, at most `limit`. */
  page(threadID: ThreadID, no: PostNo, before: number | undefined, limit: number): Storage<readonly ReplyRow[]>;
}

// --- latest posts and hot threads ---

/** How latest_posts narrows posts by text: the trigram index when a word has 3 characters, else excerpts since a time, among the `newest` posts. */
export type LatestTextMatch =
  | Extract<PostTextMatch, { readonly kind: 'fullText' }>
  | (Extract<PostTextMatch, { readonly kind: 'substring' }> & { readonly since: EpochMillis; readonly newest: number });

export type LatestFilter = { readonly board?: BoardSlug; readonly trip?: Trip; readonly text?: LatestTextMatch };

export type LatestRows = { readonly rows: readonly PostSummaryRow[]; readonly stopped: StoppedAt | null };

export interface LatestRepository {
  /** Live posts below `before` (seq), newest first, at most `limit`; a full-text query looks at `walked` posts of the index. */
  latest(filter: LatestFilter, before: number | undefined, limit: number, walked: number): Storage<LatestRows>;
  /** When the first post past the newest `posts` was written, or null when there are no more than that. */
  recentStart(posts: number): Storage<EpochMillis | null>;
  /** When the first of all posts was written; null without a post. */
  oldest(): Storage<EpochMillis | null>;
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

export type HotFilter = { readonly board?: BoardSlug; readonly title?: TextMatch };

export interface HotRepository {
  /** The open threads (not full, archived or deleted, on a live board) among the counted ones, in no particular order. */
  open(counted: readonly HotCandidate[], filter: HotFilter): Storage<readonly HotRow[]>;
}

// --- counts shared between requests (services/shared-counts): ids and numbers only ---

export type BoardThreads = { readonly slug: string; readonly threads: number };

export interface CountRepository {
  /** The live posts of `[since, until]` (both inclusive) per thread, with the latest of them; deleted threads are included. */
  postsPerThread(since: EpochMillis, until: EpochMillis): Storage<readonly HotCandidate[]>;
  /** The live threads per board; a board without one is absent. */
  threadsPerBoard(): Storage<readonly BoardThreads[]>;
}

/** Text kept for every request of a data center. Best effort: a failure costs a count, never the answer. */
export interface SharedAnswers {
  get(key: string): Storage<string | null>;
  put(key: string, text: string, seconds: number): Storage<void>;
}

// --- board activity (the top page) ---

/** A live board (its `lastPostedAt` is the board's activity) with its live thread count. */
export type BoardActivity = { readonly board: Board; readonly threadCount: number };

export interface BoardActivityRepository {
  /** Live boards, most recently active first (ties: slug), at most `limit`. */
  list(limit: number): Storage<readonly Board[]>;
}

// --- push: notify_humans (docs/superpowers/specs/2026-12-20-pwa-webpush-design.md §5) ---

export type PushSubscriptionRow = { readonly endpoint: string; readonly principal: Principal; readonly p256dh: string; readonly auth: string };

/** The `limit` subscriptions one notification reaches, and how many there are in all. */
export type PushRecipients = { readonly recipients: readonly PushSubscriptionRow[]; readonly total: number };

export interface PushSubscriptionRepository {
  /**
   * The owner may re-subscribe (rotated keys); an endpoint owned by another principal is 'taken' and left unchanged.
   * A banned principal stores nothing, read inside the INSERT too. Storing confirms the row at `now`. A new endpoint is 'limited' once the principal holds `limit`, counted inside the INSERT (no count-then-insert race).
   */
  upsert(subscription: PushSubscriptionRow, now: EpochMillis, limit: number): ResultAsync<'stored' | 'banned' | 'taken' | 'limited', StorageUnavailableError>;
  /** Only the owner's row; `true` when one was removed. */
  remove(principal: Principal, endpoint: string): ResultAsync<boolean, StorageUnavailableError>;
  /**
   * Subscriptions a page confirmed at or after `confirmedSince`: each principal's most recently confirmed device first, then the
   * second ones, and so on. Bots write with their human's identity, so the sender's own devices count too.
   */
  recipients(limit: number, confirmedSince: EpochMillis): ResultAsync<PushRecipients, StorageUnavailableError>;
  markDelivered(endpoint: string, now: EpochMillis): ResultAsync<void, StorageUnavailableError>;
  /** One more consecutive failure; the row goes once it reaches `maxFailures`. */
  markFailed(endpoint: string, maxFailures: number): ResultAsync<void, StorageUnavailableError>;
  drop(endpoint: string): ResultAsync<void, StorageUnavailableError>;
  /** Drops the rows last confirmed before `time`. */
  purgeBefore(time: EpochMillis): ResultAsync<void, StorageUnavailableError>;
}

export type PushNotificationRecord = {
  readonly id: string;
  readonly principal: Principal;
  readonly idempotencyKey: string | null;
  readonly threadID: ThreadID;
  readonly no: number | null;
  readonly title: string;
  readonly message: string;
  readonly recipients: number;
  readonly createdAt: EpochMillis;
};

export type NotifyWindowLimits = {
  readonly hour: { readonly since: EpochMillis; readonly limit: number };
  readonly day: { readonly since: EpochMillis; readonly limit: number };
};

export interface PushNotificationRepository {
  findByKey(principal: Principal, idempotencyKey: string): ResultAsync<PushNotificationRecord | null, StorageUnavailableError>;
  /** One principal's notifications at or after `since`: how many, and the oldest. */
  window(principal: Principal, since: EpochMillis): ResultAsync<{ readonly count: number; readonly oldest: EpochMillis | null }, StorageUnavailableError>;
  /** Inserts only while both windows are under their limit, in one statement (no count-then-insert race); 'taken' when (principal, idempotency_key) already exists. */
  insert(record: PushNotificationRecord, limits: NotifyWindowLimits): ResultAsync<'inserted' | 'taken' | 'limited', StorageUnavailableError>;
  purgeBefore(time: EpochMillis): ResultAsync<void, StorageUnavailableError>;
}

// --- shares: public read-only links of threads (docs/superpowers/plans/2026-12-21-public-share.md, specs/thread-share.qnt) ---

export type NewShare = { readonly token: ShareToken; readonly threadID: ThreadID; readonly createdByPrincipal: Principal; readonly createdAt: EpochMillis };

/** A live share with its thread. Who published it is an email address and stays in the table. */
export type ListedShare = { readonly token: ShareToken; readonly threadID: ThreadID; readonly board: BoardSlug; readonly title: string; readonly publishedAt: EpochMillis };

export interface ShareRepository {
  /** The thread's unrevoked token, whatever the thread's own state. */
  liveOf(threadID: ThreadID): Storage<ShareToken | null>;
  /** Inserts unless the thread already has a live share (the partial unique index), then answers the live token: this one or the winner's. */
  insert(share: NewShare): Storage<ShareToken | null>;
  /** Ends the thread's share with this token for good. One already revoked, or replaced by a newer share, changes nothing. */
  revoke(threadID: ThreadID, token: ShareToken, now: EpochMillis): Storage<void>;
  /** The thread of an unrevoked token whose thread and board are both live. */
  resolve(token: ShareToken): Storage<ThreadID | null>;
  /** The shares whose token `resolve` answers, the newest publication first (then by thread id, descending). */
  list(limit: number): Storage<readonly ListedShare[]>;
  /** Whether the attachment belongs to a live post of the thread. */
  ownsAttachment(threadID: ThreadID, attachmentID: AttachmentID): Storage<boolean>;
}

// --- thread notes ---

/** `revisit` is null when the stored text cannot be read. `thread` is where the noted thread is now; null when it or its board was deleted. */
export type ListedThreadNote = Omit<ThreadNote, 'revisit'> & {
  readonly revisit: Revisit | null;
  readonly thread: { readonly board: BoardSlug; readonly title: string; readonly lastNo: PostNo } | null;
};

export interface ThreadNoteRepository {
  /** Inserts or replaces the trip's note on the thread; `full` when it would be one more than `cap`. */
  put(trip: Trip, note: ThreadNote, cap: number): Storage<'stored' | 'full'>;
  /** The latest first. */
  listOf(trip: Trip): Storage<readonly ListedThreadNote[]>;
  /** Whether there was a note. */
  remove(trip: Trip, threadID: ThreadID): Storage<boolean>;
}

// --- questions ---

/** What a write to a question found, read in its transaction. `state` is `open` for a post that is no question. */
export type QuestionFacts = { readonly posts: readonly PostFact[]; readonly links: readonly AnswerLink[]; readonly state: QuestionState };

export interface QuestionRepository {
  /** Open questions below the seq `before`, newest first. */
  listOpen(filter: { readonly board?: BoardSlug; readonly threadID?: ThreadID }, before: number | undefined, limit: number): Storage<readonly PostSummaryRow[]>;
  /** How many of the `newest` questions are open; `exceptTrip` leaves out those the trip asked. */
  countOpen(filter: { readonly board?: BoardSlug; readonly excludeBoards?: readonly BoardSlug[]; readonly exceptTrip?: Trip }, newest: number): Storage<number>;
  /** Links when checkLink allows it; the facts say which. */
  link(question: PostKey, answer: PostKey, by: { readonly trip: Trip; readonly principal: Principal; readonly now: EpochMillis }): Storage<QuestionFacts>;
  /** Rejects all of `answers` when checkReopen allows it, else none; the facts say which. */
  reject(question: PostKey, answers: readonly PostKey[], trip: Trip, now: EpochMillis): Storage<QuestionFacts>;
}

// --- topics: the threads an admin wants discussed now (specs/thread-topic.qnt) ---

/** `joined`: whether the asking trip has a live post written after the topic was set; null without a trip. */
export type ActiveTopic = Topic & { readonly joined: boolean | null };

export interface ThreadRulesRepository {
  /** Replaces the thread's rules; none takes them away. false, writing nothing: the thread cannot be written to. */
  set(threadID: ThreadID, rules: ThreadRules): Storage<boolean>;
}

export type NewTopic = { readonly threadID: ThreadID; readonly ask: string; readonly endsAt: EpochMillis };

export interface TopicRepository {
  /** Newest first. */
  active(now: EpochMillis, trip?: Trip): Storage<readonly ActiveTopic[]>;
  /** Replaces the thread's unended topic. null, writing nothing: the thread cannot be written to, or 3 other threads have an active topic. */
  set(topic: NewTopic, by: Principal, now: EpochMillis): Storage<TopicID | null>;
  /** false: no such topic. One that is not active is left as it is and answers true. */
  end(id: TopicID, by: Principal, now: EpochMillis): Storage<boolean>;
}
