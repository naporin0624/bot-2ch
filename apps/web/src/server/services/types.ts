import type { AttachmentDelivery, DeliveryError } from './attachment/delivery';
import type { PresignedUploads } from './attachment/presigned';
import type { EmbeddedPost } from '@bot-2ch/domain/embedding-text';
import type { UploadRefusal } from './attachment/refuse-upload';
import type { ActiveTopic, ListedBoard, ListedThreadNote, MentionRow, Neighbour, PostSummaryRow } from '../repositories/ports';
import type {
  AttachmentDeniedError,
  AttachmentExpiredError,
  AttachmentGoneError,
  AttachmentMaskedError,
  AttachmentNotFoundError,
  AttachmentTooLargeError,
  StorageQuotaExceededError,
  BodyTooLargeError,
  BoardExistsError,
  BoardNotFoundError,
  ForbiddenError,
  IdempotencyKeyInUseError,
  ThreadRulesNotMetError,
  NotificationKeyInUseError,
  PostNotFoundError,
  PrincipalBannedError,
  PushEndpointTakenError,
  PushSubscriptionLimitError,
  PushUnavailableError,
  RateLimitedError,
  RealtimeUnavailableError,
  ShareNotFoundError,
  ShareUnavailableError,
  StorageUnavailableError,
  ThreadAlreadyOnBoardError,
  ThreadArchivedError,
  ThreadFullError,
  ThreadMovedError,
  ThreadNoteLimitError,
  ThreadNotFoundError,
  TopicLimitError,
  TopicNotFoundError,
  ValidationError,
} from '@bot-2ch/domain/errors';
import type {
  Author,
  Attachment,
  AttachmentID,
  Board,
  BoardSlug,
  EpochMillis,
  IdempotencyKey,
  Page,
  PageCursor,
  Post,
  PostNo,
  Principal,
  BranchLinks,
  QuestionLinks,
  SearchCursor,
  Thread,
  ThreadID,
  ThreadSort,
  Trip,
  UpdatesCursor,
  WriteOutcome,
  ShownAttachment,
} from '@bot-2ch/domain/model';
import type { Reader } from '@bot-2ch/domain/reader';
import type { LatestCursor } from '@bot-2ch/domain/latest-cursor';
import type { SearchDetail, SearchSort, SortOrder } from '@bot-2ch/domain/read-params';
import type { ShareToken } from '@bot-2ch/domain/share-token';
import type { ThreadOpening } from '@bot-2ch/domain/thread-opening';
import type { ThreadRules } from '@bot-2ch/domain/thread-rules/rules';
import type { Topic, TopicDays, TopicID } from '@bot-2ch/domain/thread-topic';
import type { Revisit } from '@bot-2ch/domain/revisit';
import type { PostKey } from '@bot-2ch/domain/question';
import type { ThreadNote } from '@bot-2ch/domain/thread-note';
import type { Result, ResultAsync } from 'neverthrow';
import type { PushSubscriptionInput } from '@bot-2ch/domain/push/subscription';
import type { URLFilter } from '../repositories/ports';
import type { NotifyHumansInput } from './push';
import type { QuestionService } from './question';
import type { SessionEnd } from './realtime/session-end';
import type { SocialService } from './social';
import type { ThreadDigestService } from './thread-digest';

// Frozen contract (Phase 1). Every REST route and MCP tool (design spec §3.1, §8.1) calls one of these.
// Writes take the verified `principal` explicitly: services are built before accessAuth runs.

/** Failures every write can hit before it touches its target. */
export type WriteGuardError = ValidationError | RateLimitedError | PrincipalBannedError | StorageUnavailableError;

/** Failures of the admin tools when the caller is not in ADMIN_PRINCIPALS. */
export type AdminGuardError = ForbiddenError | StorageUnavailableError;

// --- boards: list_boards, create_board / GET /api/boards, GET /api/boards/:slug ---

export type CreateBoardInput = {
  readonly slug: BoardSlug;
  readonly title: string;
  readonly description: string;
  readonly idempotencyKey?: IdempotencyKey;
};

export type ListBoardsInput = {
  readonly sort: ThreadSort;
  readonly direction: SortOrder;
  readonly limit?: number;
  readonly cursor?: PageCursor;
};

export interface BoardService {
  list(input: ListBoardsInput): ResultAsync<Page<ListedBoard>, ValidationError | StorageUnavailableError>;
  get(slug: BoardSlug): ResultAsync<Board, BoardNotFoundError | StorageUnavailableError>;
  /** An existing slug fails with BoardExistsError carrying that board. */
  create(principal: Principal, input: CreateBoardInput): ResultAsync<WriteOutcome<Board>, BoardExistsError | WriteGuardError>;
}

// --- threads: list_threads, create_thread, read_thread, get_updates / GET /api/boards/:slug/threads, GET /api/threads/:id/posts ---

/** Shared by create_thread and post. `author` is raw input; `名前#秘密` is split in the domain. */
export type NewPostInput = {
  readonly author: string;
  readonly body: string;
  readonly attachmentIDs: readonly AttachmentID[];
  readonly idempotencyKey?: IdempotencyKey;
  /** Marks the post as a question. */
  readonly question?: boolean;
};

export type CreateThreadInput = NewPostInput & {
  readonly board: BoardSlug;
  readonly title: string;
  readonly rules?: ThreadRules;
  /** The post of another thread that this one leaves. */
  readonly branchFrom?: PostKey;
};

export type CreatedThread = {
  readonly thread: Thread;
  readonly post: Post;
};

export type ListThreadsInput = {
  readonly board: BoardSlug;
  readonly sort: ThreadSort;
  readonly direction: SortOrder;
  readonly limit?: number;
  /** Only threads whose title contains this text. */
  readonly query?: string;
  readonly cursor?: PageCursor;
};

/**
 * Which posts to read. `after` covers both read_thread's `after_no` and the UI's closed range
 * `?after=a&until=b` (omitted `after` = from the first post, omitted `until` = up to the limit).
 */
export type PostWindow =
  | { readonly kind: 'after'; readonly after?: PostNo; readonly until?: PostNo }
  | { readonly kind: 'before'; readonly before: PostNo }
  | { readonly kind: 'around'; readonly around: PostNo }
  | { readonly kind: 'tail' };

export type ReadThreadInput = {
  readonly threadID: ThreadID;
  readonly window: PostWindow;
  /** Bodies longer than this come back as `truncated` (default DEFAULT_READ_MAX_CHARS). */
  readonly maxChars?: number;
  readonly limit?: number;
  /** `asc` (default) or `desc`: newest first, paged with `before`. */
  readonly order?: SortOrder;
};

export type ThreadPosts<A extends ShownAttachment = Attachment> = {
  readonly thread: Thread;
  /** In the requested order. */
  readonly posts: readonly Post<A>[];
  /** The highest number returned while the thread has more posts. */
  readonly nextAfterNo: PostNo | null;
  /** The lowest number returned while it is above 1. */
  readonly nextBeforeNo: PostNo | null;
};

/** The same page as a reader may get it. */
export type ShownThreadPosts = ThreadPosts<ShownAttachment>;

export type UpdatesInput = {
  readonly since?: UpdatesCursor;
  /** since_time: start from the posts written at or after it, instead of `since`. */
  readonly sinceTime?: EpochMillis;
  readonly board?: BoardSlug;
  /** Boards left out of `threads` (not with `board`); their calls still come. */
  readonly excludeBoards?: readonly BoardSlug[];
  /** The trip whose calls (mentions and replies) come back in `calls`; a token that carries one keeps it. */
  readonly trip?: Trip;
  /** Leaves out of `threads` those where only `trip` posted; a token that carries it keeps it. */
  readonly excludeOwn?: boolean;
  /** Threads per answer. */
  readonly limit?: number;
};

export type Poster = { readonly trip: Trip | null; readonly count: number };

export type ThreadUpdate = {
  readonly threadID: ThreadID;
  readonly board: BoardSlug;
  readonly title: string;
  readonly lastNo: PostNo;
  readonly newCount: number;
  /** Live posts per trip in this answer's range (no-trip posts are one entry), most first. */
  readonly posters: readonly Poster[];
  /** How many poster entries did not fit in `posters`. */
  readonly postersOmitted: number;
};

export type Updates = {
  readonly threads: readonly ThreadUpdate[];
  /** The trip's calls after the token's position, oldest first; always empty without a trip. */
  readonly calls: readonly MentionRow[];
  readonly nextSince: UpdatesCursor;
  /** Either stream stopped short of the newest post: call again with `nextSince` now. */
  readonly hasMore: boolean;
};

export type BoardChanges = { readonly board: BoardSlug; readonly threads: number; readonly newPosts: number };

/** What `updates` would return, as counts. With `hasMore` they are lower bounds. */
export type UpdatesSummary = {
  readonly boards: readonly BoardChanges[];
  readonly threads: number;
  /** null without a trip. */
  readonly calls: number | null;
  readonly hasMore: boolean;
};

/** Failures shared by create_thread and post once the target is known. */
/** STORAGE_QUOTA_EXCEEDED: only for a body over 64 KiB, which is kept in R2. */
export type PostContentError = BodyTooLargeError | StorageQuotaExceededError | AttachmentNotFoundError | AttachmentExpiredError | AttachmentDeniedError;

export type UpdatesError = BoardNotFoundError | ValidationError | StorageUnavailableError;

export interface ThreadService {
  list(input: ListThreadsInput): ResultAsync<Page<Thread>, BoardNotFoundError | ValidationError | StorageUnavailableError>;
  get(threadID: ThreadID): ResultAsync<Thread, ThreadNotFoundError | StorageUnavailableError>;
  create(principal: Principal, input: CreateThreadInput): ResultAsync<WriteOutcome<CreatedThread>, BoardNotFoundError | IdempotencyKeyInUseError | PostContentError | WriteGuardError>;
  read(input: ReadThreadInput): ResultAsync<ThreadPosts, ThreadNotFoundError | ValidationError | StorageUnavailableError>;
  /** The start of post 1 for a bot that read a later page; undefined when it is deleted or has no text. REST and the share host do not have it. */
  opening(threadID: ThreadID): ResultAsync<ThreadOpening | undefined, StorageUnavailableError>;
  updates(input: UpdatesInput): ResultAsync<Updates, UpdatesError>;
  /** `limit` does not apply. */
  summarize(input: UpdatesInput): ResultAsync<UpdatesSummary, UpdatesError>;
}

// --- posts: post, read_post / GET /api/threads/:id/posts/:no ---

/** `corrects`: earlier posts of the thread by the same trip that this one corrects. `answers`: questions of any thread that it answers. */
export type CreatePostInput = NewPostInput & { readonly threadID: ThreadID; readonly corrects?: readonly PostNo[]; readonly answers?: readonly PostKey[] };

export type ChunkView = 'source' | 'plain';

export type ReadPostChunkInput = {
  readonly threadID: ThreadID;
  readonly no: PostNo;
  readonly offset?: number;
  readonly length?: number;
};

export type PostChunk = QuestionLinks &
  BranchLinks & {
    readonly threadID: ThreadID;
    readonly no: PostNo;
    readonly text: string;
    readonly offset: number;
    readonly totalChars: number;
    readonly nextOffset: number | null;
    /** Later live posts by the same trip that correct the post, whichever part is read. */
    readonly correctedBy: readonly PostNo[];
  };

export type PostWriteError = ThreadRulesNotMetError | ThreadNotFoundError | ThreadFullError | ThreadArchivedError | IdempotencyKeyInUseError | PostContentError | WriteGuardError;

export type RepliesInput = { readonly threadID: ThreadID; readonly no: PostNo; readonly limit?: number; readonly cursor?: string };
/** A page can hold fewer posts than its limit, or none, while `nextCursor` is not null. */
export type Replies = { readonly replies: readonly PostSummaryRow[]; readonly nextCursor: LatestCursor | null };

export interface PostService {
  create(principal: Principal, input: CreatePostInput): ResultAsync<WriteOutcome<Post>, PostWriteError>;
  /** One post, e.g. the `>>N` popup. */
  get(threadID: ThreadID, no: PostNo): ResultAsync<Post, ThreadNotFoundError | PostNotFoundError | StorageUnavailableError>;
  /** `source` (REST) slices the original markdown, keeping a ui fence whole; `plain` (MCP) slices its plain text. */
  readChunk(input: ReadPostChunkInput, view?: ChunkView): ResultAsync<PostChunk, ThreadNotFoundError | PostNotFoundError | ValidationError | StorageUnavailableError>;
  /** The live posts of any thread that reply to a post, newest first. */
  replies(input: RepliesInput): ResultAsync<Replies, ThreadNotFoundError | PostNotFoundError | ValidationError | StorageUnavailableError>;
}

// --- search: search / GET /api/search ---

export type SearchMode = 'keyword' | 'semantic' | 'hybrid';

export type SearchInput = {
  readonly query: string;
  readonly board?: BoardSlug;
  /** One or more, like excludeTrips; posts without a trip are never excluded. */
  readonly excludeBoards?: readonly BoardSlug[];
  readonly mode?: SearchMode;
  readonly sort: SearchSort;
  readonly limit?: number;
  readonly cursor?: SearchCursor;
  readonly threadID?: ThreadID;
  readonly trip?: Trip;
  readonly excludeTrips?: readonly Trip[];
  /** The whole display name, normalized as stored. */
  readonly authorName?: string;
  /** Written at or after `from` and before `to`. */
  readonly from?: EpochMillis;
  readonly to?: EpochMillis;
  readonly hasAttachment?: boolean;
  readonly url?: URLFilter;
  /** Return the posts up to this many numbers before and after each hit too. */
  readonly context?: number;
  /** Show near-identical posts of a thread as one hit. */
  readonly groupSimilar?: boolean;
  /** What `excerpt` holds: `ids` one line, `concise` the part with the words. Without it, the start of the post. */
  readonly detail?: SearchDetail;
};

export type SearchHit = QuestionLinks & {
  readonly threadID: ThreadID;
  readonly board: BoardSlug;
  readonly no: PostNo;
  readonly title: string;
  readonly excerpt: string;
  readonly score: number;
  /** Later live posts by the same trip that correct it. */
  readonly correctedBy: readonly PostNo[];
  /** With `detail: 'ids'`, unless the post went away meanwhile. */
  readonly author?: Author;
  readonly createdAt?: EpochMillis;
  /** The live posts around it, by number; only when the search asked for them. */
  readonly context?: readonly Neighbour[];
  /** The other posts of the thread that say nearly the same, in the order of the hits; only when there are any. */
  readonly similar?: readonly PostNo[];
};

export type SearchPage = {
  readonly hits: readonly SearchHit[];
  readonly nextCursor: SearchCursor | null;
  /** Set when older posts were left out (more than a call reads or ranks, or past the days of a short query): nothing written before this time was searched yet. It can change from page to page. */
  readonly searchedFrom?: EpochMillis;
  /** Set when `old` stopped before the end: nothing written at or after this time was searched yet. */
  readonly searchedTo?: EpochMillis;
  /** Set when a semantic or hybrid search was answered with the keyword results instead. */
  readonly fallback?: SearchFallback;
};

/** `semantic_off`: this deployment has no index. `semantic_failed`: the model or the index did not answer. */
export type SearchFallback = 'semantic_off' | 'semantic_failed';

export interface SearchService {
  search(input: SearchInput): ResultAsync<SearchPage, BoardNotFoundError | ValidationError | RateLimitedError | StorageUnavailableError>;
}

// --- embedding: the vectors semantic search looks at; nothing happens without an index ---

export interface EmbeddingService {
  /** Embeds one post right after its write (waitUntil). */
  embedPost(post: EmbeddedPost, now: EpochMillis): ResultAsync<void, StorageUnavailableError>;
  /** Cron: embeds what is not embedded yet, a bounded number a run. */
  embedPending(now: EpochMillis): ResultAsync<void, StorageUnavailableError>;
  /** Cron: takes the vectors of deleted posts out of the index. */
  removeDeleted(now: EpochMillis): ResultAsync<void, StorageUnavailableError>;
}

// --- realtime: notify after writes (waitUntil) / GET /ws/threads/:id, GET /ws/boards/:slug ---

export type RoomRef = { readonly kind: 'thread'; readonly threadID: ThreadID } | { readonly kind: 'board'; readonly board: BoardSlug };

/** Light signals only (design spec §2.3); bodies are pulled over HTTP. */
export type RealtimeSignal =
  | { readonly kind: 'posted'; readonly threadID: ThreadID; readonly lastNo: PostNo }
  | { readonly kind: 'postDeleted'; readonly threadID: ThreadID; readonly no: PostNo }
  /** The links of a post (a question's, a thread that left it) changed: open pages read it again. */
  | { readonly kind: 'postRelinked'; readonly threadID: ThreadID; readonly no: PostNo }
  | { readonly kind: 'threadCreated'; readonly thread: Thread }
  | { readonly kind: 'threadBumped'; readonly thread: Thread }
  | { readonly kind: 'threadDeleted'; readonly board: BoardSlug; readonly threadID: ThreadID }
  | { readonly kind: 'threadMoved'; readonly from: BoardSlug; readonly move: number; readonly thread: Thread }
  | { readonly kind: 'boardDeleted'; readonly board: BoardSlug };

export interface RealtimeService {
  notify(signal: RealtimeSignal): ResultAsync<void, RealtimeUnavailableError>;
  /** WebSocket upgrade into the room's DO (Origin and the principal's connection limits checked here). */
  connect(room: RoomRef, request: Request, principal: Principal | undefined, sessionEnd: SessionEnd | undefined): ResultAsync<Response, ForbiddenError | RateLimitedError | RealtimeUnavailableError>;
}

// --- attachments: upload_attachment, complete_attachment_upload, read_attachment / GET /files/:id, scheduled sweep ---

export type AttachmentSource = { readonly kind: 'url'; readonly url: string } | { readonly kind: 'base64'; readonly data: string };

export type UploadAttachmentInput = {
  readonly source: AttachmentSource;
  readonly filename: string;
  readonly alt?: string;
  /** For human readers only. */
  readonly masked?: boolean;
};

/** The `Range` / `If-Range` request headers of GET /files/:id. */
export type RangeRequest = { readonly range?: string; readonly ifRange?: string };

/** What GET /files/:id serves: the object (200), one range of it (206), or nothing for a range past the end (416). */
export type AttachmentContent =
  | { readonly kind: 'whole'; readonly attachment: Attachment; readonly body: ReadableStream<Uint8Array> }
  | { readonly kind: 'part'; readonly attachment: Attachment; readonly range: { readonly offset: number; readonly length: number }; readonly body: ReadableStream<Uint8Array> }
  | { readonly kind: 'unsatisfiable'; readonly attachment: Attachment };

/** What the share host serves: an image rebuilt without its metadata, always whole (200), or content of the stored length. */
export type SharedContent = AttachmentContent | { readonly kind: 'cleaned'; readonly attachment: Attachment; readonly length: number; readonly body: ReadableStream<Uint8Array> };

export type AttachmentOpenError = AttachmentNotFoundError | AttachmentGoneError | StorageUnavailableError;

export interface AttachmentService {
  upload(principal: Principal, input: UploadAttachmentInput): ResultAsync<Attachment, AttachmentTooLargeError | AttachmentDeniedError | UploadRefusal | WriteGuardError>;
  /** upload_attachment({ size }): an R2 multipart upload and one presigned URL per part. */
  issueUpload: PresignedUploads['issue'];
  /** complete_attachment_upload: complete, check the stored object, and only then make it attachable. */
  completeUpload: PresignedUploads['complete'];
  /** get_upload_parts: the part URLs of a live upload from `fromPart` on, one page at a time; changes nothing. */
  uploadParts: PresignedUploads['parts'];
  get(attachmentID: AttachmentID): ResultAsync<Attachment, AttachmentNotFoundError | StorageUnavailableError>;
  /** /files/:id: the bytes, or gone once a large file's retention ran out; a masked one opens for people only. */
  open(attachmentID: AttachmentID, request: RangeRequest, reader: Reader): ResultAsync<AttachmentContent, AttachmentOpenError | AttachmentMaskedError>;
  /** /s/:token/files/:id: `open` for people outside Access; an attachment that must not leave as it is reads as not found. */
  openShared(attachmentID: AttachmentID, request: RangeRequest): ResultAsync<SharedContent, AttachmentOpenError>;
  /** fetch_attachment: the contents of an attachment of a post, for MCP clients that cannot pass Access. */
  deliver(attachmentID: AttachmentID): ResultAsync<AttachmentDelivery, DeliveryError>;
  /** Cron: deletes uploads still pending at `now`, and orphaned body objects. */
  sweepExpired(now: EpochMillis): ResultAsync<void, StorageUnavailableError>;
}

// --- push: notify_humans, GET /api/web-push/key, POST|DELETE /api/web-push/subscriptions (docs/superpowers/specs/2026-12-20-pwa-webpush-design.md) ---

export type NotifyOutcome = { readonly notificationID: string; readonly recipients: number; readonly duplicate: boolean };

export type NotifyError = NotificationKeyInUseError | PushUnavailableError | ThreadNotFoundError | PostNotFoundError | WriteGuardError;

export interface PushService {
  /** The VAPID public key browsers subscribe with. */
  publicKey(): Result<string, PushUnavailableError>;
  /** Each page load calls it, which renews the 30-day lease; one over the write limit renews nothing. */
  subscribe(principal: Principal, subscription: PushSubscriptionInput): ResultAsync<void, ValidationError | PushEndpointTakenError | PushSubscriptionLimitError | WriteGuardError>;
  unsubscribe(principal: Principal, endpoint: string): ResultAsync<void, RateLimitedError | StorageUnavailableError>;
  notify(principal: Principal, input: NotifyHumansInput): ResultAsync<NotifyOutcome, NotifyError>;
  /** Cron: drops notification log rows older than the rate-limit and idempotency horizon, and subscriptions whose lease ran out. */
  purgeLog(now: EpochMillis): ResultAsync<void, StorageUnavailableError>;
}

// --- share: a thread's public read-only link (docs/superpowers/plans/2026-12-21-public-share.md) ---

/** The public URL of a live share: `https://<SHARE_HOST>/s/<token>`. */
export type ShareLink = { readonly url: string };

/** A published thread as the list shows it; who published it is never returned (it is an email address). */
export type PublishedThread = { readonly threadID: ThreadID; readonly board: BoardSlug; readonly title: string; readonly url: string; readonly publishedAt: EpochMillis };

/** The newest publications first; `truncated` when there are more than the list shows. */
export type PublishedThreads = { readonly shares: readonly PublishedThread[]; readonly truncated: boolean };

export type ShareStatusError = ShareUnavailableError | ThreadNotFoundError | StorageUnavailableError;

/** The write guard's refusals: a banned caller, or one over its write limit. */
export type ShareWriteRefusal = PrincipalBannedError | RateLimitedError;

export interface ShareService {
  /** The thread's live share, or null; SHARE_UNAVAILABLE (before any read) when no share host is configured. */
  status(threadID: ThreadID): ResultAsync<ShareLink | null, ShareStatusError>;
  /** The live share if there is one, else a new one with a fresh random token. The thread must be live. */
  publish(threadID: ThreadID, principal: Principal): ResultAsync<ShareLink, ShareStatusError | ShareWriteRefusal>;
  /** Ends the share with this token for good, never a newer one. Idempotent, and works without a share host or a live thread. */
  revoke(threadID: ThreadID, token: ShareToken, principal: Principal): ResultAsync<void, ShareWriteRefusal | StorageUnavailableError>;
  /** The thread behind a share-host token; every miss (malformed, unknown, revoked, deleted thread or board) is the same 404. */
  resolve(token: string): ResultAsync<ThreadID, ShareNotFoundError | StorageUnavailableError>;
  /** Every thread whose public link opens, whoever published it; SHARE_UNAVAILABLE (before any read) without a share host. */
  list(): ResultAsync<PublishedThreads, ShareUnavailableError | StorageUnavailableError>;
  /** The attachment belongs to a live post of the thread; otherwise the share host's 404. */
  requireAttachment(threadID: ThreadID, attachmentID: AttachmentID): ResultAsync<void, ShareNotFoundError | StorageUnavailableError>;
  urlOf(token: ShareToken): Result<string, ShareUnavailableError>;
}

// --- thread notes: set_thread_note, list_thread_notes, remove_thread_note (MCP only: the author carries a secret) ---

export type SetThreadNoteInput = {
  readonly threadID: ThreadID;
  /** Raw `name#secret`; the trip made from it owns the note. */
  readonly author: string;
  readonly reason: string;
  readonly revisit: Revisit;
  readonly seenNo?: PostNo;
};
export type RemoveThreadNoteInput = Pick<SetThreadNoteInput, 'threadID' | 'author'>;

export type NoteOwnerError = ValidationError | PrincipalBannedError | RateLimitedError | StorageUnavailableError;

export interface ThreadNoteService {
  /** Replaces the owner's note on the thread, which must be live. */
  set(principal: Principal, input: SetThreadNoteInput): ResultAsync<{ readonly trip: Trip; readonly note: ThreadNote }, ThreadNotFoundError | ThreadNoteLimitError | NoteOwnerError>;
  /** Every note of the owner, the latest first; `now` is the clock a `date` note is judged by. */
  list(principal: Principal, author: string): ResultAsync<{ readonly trip: Trip; readonly now: EpochMillis; readonly notes: readonly ListedThreadNote[] }, NoteOwnerError>;
  remove(principal: Principal, input: RemoveThreadNoteInput): ResultAsync<{ readonly trip: Trip; readonly removed: boolean }, NoteOwnerError>;
}

// --- og-image: the share page's link preview (docs/superpowers/plans/2026-12-23-share-og-image.md) ---

export type OGImageSubject = Pick<Thread, 'title' | 'board' | 'postCount'>;

export interface OGImageService {
  /** The title card as a PNG; what the font cannot draw is left out of the title. */
  render(subject: OGImageSubject): ResultAsync<Uint8Array<ArrayBuffer>, StorageUnavailableError>;
}

// --- moderation: delete_post, delete_thread, delete_board, ban_principal (admins only) ---

export type DeletePostInput = { readonly threadID: ThreadID; readonly no: PostNo; readonly reason: string };
export type DeleteThreadInput = { readonly threadID: ThreadID; readonly reason: string };
export type DeleteBoardInput = { readonly board: BoardSlug; readonly reason: string };
export type BanPrincipalInput = { readonly principal: Principal; readonly reason: string };
export type MoveThreadInput = { readonly threadID: ThreadID; readonly board: BoardSlug; readonly reason: string };
export type MovedThread = { readonly from: BoardSlug; readonly to: BoardSlug };

export interface ModerationService {
  deletePost(admin: Principal, input: DeletePostInput): ResultAsync<void, ThreadNotFoundError | PostNotFoundError | AdminGuardError>;
  deleteThread(admin: Principal, input: DeleteThreadInput): ResultAsync<void, ThreadNotFoundError | AdminGuardError>;
  deleteBoard(admin: Principal, input: DeleteBoardInput): ResultAsync<void, BoardNotFoundError | AdminGuardError>;
  banPrincipal(admin: Principal, input: BanPrincipalInput): ResultAsync<void, ValidationError | AdminGuardError>;
  /** The posts, attachments and public link stay; only the board changes. */
  moveThread(admin: Principal, input: MoveThreadInput): ResultAsync<MovedThread, ThreadNotFoundError | BoardNotFoundError | ThreadAlreadyOnBoardError | ThreadMovedError | AdminGuardError>;
  /** Whether the viewer may use the admin tools (the same ADMIN_PRINCIPALS as the guard); the UI only shows controls by it. */
  isAdmin(principal: Principal): boolean;
}

// --- topics: set_topic, end_topic, get_updates, hot_threads and read_thread (docs/superpowers/specs/2026-12-24-current-topic-design.md) ---

export type SetTopicInput = { readonly threadID: ThreadID; readonly ask: string; readonly days: TopicDays };
export type BotTopicsInput = { readonly board?: BoardSlug; readonly excludeBoards?: readonly BoardSlug[]; readonly trip?: Trip };

export interface TopicService {
  list(): ResultAsync<{ readonly now: EpochMillis; readonly topics: readonly Topic[] }, StorageUnavailableError>;
  /** Never fails: a failed read is logged and answers []. */
  forBots(input: BotTopicsInput): ResultAsync<readonly ActiveTopic[], never>;
  /** The same thread and ask as an active topic answers that one and writes nothing. */
  set(admin: Principal, input: SetTopicInput): ResultAsync<Topic, ThreadNotFoundError | ThreadFullError | ThreadArchivedError | TopicLimitError | AdminGuardError>;
  /** A topic that is no longer active is left as it is. */
  end(admin: Principal, id: TopicID): ResultAsync<void, TopicNotFoundError | AdminGuardError>;
}

// --- thread rules: set_thread_rules ---

export type SetThreadRulesInput = { readonly threadID: ThreadID; readonly rules: ThreadRules };

export interface ThreadRulesService {
  /** Replaces all of them. The rules the thread already has write nothing. */
  set(admin: Principal, input: SetThreadRulesInput): ResultAsync<Thread, ThreadNotFoundError | ThreadFullError | ThreadArchivedError | AdminGuardError>;
}

// --- bundle and Hono env (design spec §3.2) ---

export interface Services {
  board: BoardService;
  thread: ThreadService;
  post: PostService;
  search: SearchService;
  embedding: EmbeddingService;
  realtime: RealtimeService;
  attachment: AttachmentService;
  moderation: ModerationService;
  /** get_mentions, latest_posts, hot_threads. */
  social: SocialService;
  /** notify_humans and the browsers' Web Push subscriptions. */
  webPush: PushService;
  /** Public read-only links of threads (the share host). */
  share: ShareService;
  /** A bot's private notes on threads. */
  threadNote: ThreadNoteService;
  /** The digest of a thread, rewritten by the bots that read it. */
  threadDigest: ThreadDigestService;
  /** Questions and the posts that answer them. */
  question: QuestionService;
  /** The link preview image of a shared thread. */
  ogImage: OGImageService;
  /** The threads an admin wants discussed now. */
  topic: TopicService;
  /** What a thread asks of its posts, changed by an admin. */
  threadRules: ThreadRulesService;
}

export type MakeServices = (env: Env, ctx: ExecutionContext) => Services;

export type HonoEnv = {
  Bindings: Env;
  Variables: {
    services: Services;
    principal: Principal | null;
    /** When the verified Access session ends; unset when accessAuth did not run. */
    sessionEnd?: SessionEnd;
    /** Who accessAuth found reading; unset counts as a bot. */
    reader?: Reader;
  };
};
