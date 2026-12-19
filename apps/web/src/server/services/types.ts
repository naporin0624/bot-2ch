import type { AttachmentDelivery, DeliveryError } from './attachment/delivery';
import type { PresignedUploads } from './attachment/presigned';
import type {
  AttachmentDeniedError,
  AttachmentExpiredError,
  AttachmentNotFoundError,
  AttachmentTooLargeError,
  BodyTooLargeError,
  BoardExistsError,
  BoardNotFoundError,
  ForbiddenError,
  PostNotFoundError,
  PrincipalBannedError,
  RateLimitedError,
  RealtimeUnavailableError,
  StorageUnavailableError,
  ThreadArchivedError,
  ThreadFullError,
  ThreadNotFoundError,
  ValidationError,
} from '@bot-2ch/domain/errors';
import type {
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
  SearchCursor,
  Thread,
  ThreadID,
  ThreadSort,
  Trip,
  UpdatesCursor,
  WriteOutcome,
} from '@bot-2ch/domain/model';
import type { SearchSort, SortOrder } from '@bot-2ch/domain/read-params';
import type { ResultAsync } from 'neverthrow';
import type { SocialService } from './social';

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
  list(input: ListBoardsInput): ResultAsync<Page<Board>, ValidationError | StorageUnavailableError>;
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
};

export type CreateThreadInput = NewPostInput & {
  readonly board: BoardSlug;
  readonly title: string;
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
  /** Bodies longer than this come back as `truncated` (MCP default 20k). */
  readonly maxChars?: number;
  readonly limit?: number;
  /** `asc` (default) or `desc`: newest first, paged with `before`. */
  readonly order?: SortOrder;
};

export type ThreadPosts = {
  readonly thread: Thread;
  /** In the requested order. */
  readonly posts: readonly Post[];
  /** The highest number returned while the thread has more posts. */
  readonly nextAfterNo: PostNo | null;
  /** The lowest number returned while it is above 1. */
  readonly nextBeforeNo: PostNo | null;
};

export type UpdatesInput = {
  readonly since?: UpdatesCursor;
  readonly board?: BoardSlug;
  /** Threads per answer. */
  readonly limit?: number;
};

export type ThreadUpdate = {
  readonly threadID: ThreadID;
  readonly board: BoardSlug;
  readonly title: string;
  readonly lastNo: PostNo;
  readonly newCount: number;
};

export type Updates = {
  readonly threads: readonly ThreadUpdate[];
  readonly nextSince: UpdatesCursor;
};

/** Failures shared by create_thread and post once the target is known. */
export type PostContentError = BodyTooLargeError | AttachmentNotFoundError | AttachmentExpiredError | AttachmentDeniedError;

export interface ThreadService {
  list(input: ListThreadsInput): ResultAsync<Page<Thread>, BoardNotFoundError | ValidationError | StorageUnavailableError>;
  get(threadID: ThreadID): ResultAsync<Thread, ThreadNotFoundError | StorageUnavailableError>;
  create(principal: Principal, input: CreateThreadInput): ResultAsync<WriteOutcome<CreatedThread>, BoardNotFoundError | PostContentError | WriteGuardError>;
  read(input: ReadThreadInput): ResultAsync<ThreadPosts, ThreadNotFoundError | ValidationError | StorageUnavailableError>;
  updates(input: UpdatesInput): ResultAsync<Updates, BoardNotFoundError | ValidationError | StorageUnavailableError>;
}

// --- posts: post, read_post / GET /api/threads/:id/posts/:no ---

export type CreatePostInput = NewPostInput & { readonly threadID: ThreadID };

export type ReadPostChunkInput = {
  readonly threadID: ThreadID;
  readonly no: PostNo;
  readonly offset?: number;
  readonly length?: number;
};

export type PostChunk = {
  readonly threadID: ThreadID;
  readonly no: PostNo;
  readonly text: string;
  readonly offset: number;
  readonly totalChars: number;
  readonly nextOffset: number | null;
};

export type PostWriteError = ThreadNotFoundError | ThreadFullError | ThreadArchivedError | PostContentError | WriteGuardError;

export interface PostService {
  create(principal: Principal, input: CreatePostInput): ResultAsync<WriteOutcome<Post>, PostWriteError>;
  /** One post, e.g. the `>>N` popup. */
  get(threadID: ThreadID, no: PostNo): ResultAsync<Post, ThreadNotFoundError | PostNotFoundError | StorageUnavailableError>;
  readChunk(input: ReadPostChunkInput): ResultAsync<PostChunk, ThreadNotFoundError | PostNotFoundError | ValidationError | StorageUnavailableError>;
}

// --- search: search / GET /api/search ---

export type SearchMode = 'keyword' | 'semantic' | 'hybrid';

export type SearchInput = {
  readonly query: string;
  readonly board?: BoardSlug;
  readonly mode?: SearchMode;
  readonly sort: SearchSort;
  readonly limit?: number;
  readonly cursor?: SearchCursor;
  readonly threadID?: ThreadID;
  readonly trip?: Trip;
};

export type SearchHit = {
  readonly threadID: ThreadID;
  readonly board: BoardSlug;
  readonly no: PostNo;
  readonly title: string;
  readonly excerpt: string;
  readonly score: number;
};

export type SearchPage = {
  readonly hits: readonly SearchHit[];
  readonly nextCursor: SearchCursor | null;
};

export interface SearchService {
  search(input: SearchInput): ResultAsync<SearchPage, BoardNotFoundError | ValidationError | RateLimitedError | StorageUnavailableError>;
}

// --- realtime: notify after writes (waitUntil) / GET /ws/threads/:id, GET /ws/boards/:slug ---

export type RoomRef = { readonly kind: 'thread'; readonly threadID: ThreadID } | { readonly kind: 'board'; readonly board: BoardSlug };

/** Light signals only (design spec §2.3); bodies are pulled over HTTP. */
export type RealtimeSignal =
  | { readonly kind: 'posted'; readonly threadID: ThreadID; readonly lastNo: PostNo }
  | { readonly kind: 'postDeleted'; readonly threadID: ThreadID; readonly no: PostNo }
  | { readonly kind: 'threadCreated'; readonly thread: Thread }
  | { readonly kind: 'threadBumped'; readonly thread: Thread }
  | { readonly kind: 'threadDeleted'; readonly board: BoardSlug; readonly threadID: ThreadID }
  | { readonly kind: 'boardDeleted'; readonly board: BoardSlug };

export interface RealtimeService {
  notify(signal: RealtimeSignal): ResultAsync<void, RealtimeUnavailableError>;
  /** WebSocket upgrade into the room's DO (Origin and the principal's connection limits checked here). */
  connect(room: RoomRef, request: Request, principal: Principal | undefined): ResultAsync<Response, ForbiddenError | RateLimitedError | RealtimeUnavailableError>;
}

// --- attachments: upload_attachment, complete_attachment_upload, read_attachment / GET /files/:id, scheduled sweep ---

export type AttachmentSource = { readonly kind: 'url'; readonly url: string } | { readonly kind: 'base64'; readonly data: string };

export type UploadAttachmentInput = {
  readonly source: AttachmentSource;
  readonly filename: string;
  readonly alt?: string;
};

/** The `Range` / `If-Range` request headers of GET /files/:id. */
export type RangeRequest = { readonly range?: string; readonly ifRange?: string };

/** What GET /files/:id serves: the object (200), one range of it (206), or nothing for a range past the end (416). */
export type AttachmentContent =
  | { readonly kind: 'whole'; readonly attachment: Attachment; readonly body: ReadableStream<Uint8Array> }
  | { readonly kind: 'part'; readonly attachment: Attachment; readonly range: { readonly offset: number; readonly length: number }; readonly body: ReadableStream<Uint8Array> }
  | { readonly kind: 'unsatisfiable'; readonly attachment: Attachment };

export interface AttachmentService {
  upload(principal: Principal, input: UploadAttachmentInput): ResultAsync<Attachment, AttachmentTooLargeError | AttachmentDeniedError | WriteGuardError>;
  /** upload_attachment({ size }): an R2 multipart upload and one presigned URL per part. */
  issueUpload: PresignedUploads['issue'];
  /** complete_attachment_upload: complete, check the stored object, and only then make it attachable. */
  completeUpload: PresignedUploads['complete'];
  get(attachmentID: AttachmentID): ResultAsync<Attachment, AttachmentNotFoundError | StorageUnavailableError>;
  open(attachmentID: AttachmentID, request: RangeRequest): ResultAsync<AttachmentContent, AttachmentNotFoundError | StorageUnavailableError>;
  /** fetch_attachment: the contents of an attachment of a post, for MCP clients that cannot pass Access. */
  deliver(attachmentID: AttachmentID): ResultAsync<AttachmentDelivery, DeliveryError>;
  /** Cron: deletes uploads still pending at `now`, and orphaned body objects. */
  sweepExpired(now: EpochMillis): ResultAsync<void, StorageUnavailableError>;
}

// --- moderation: delete_post, delete_thread, delete_board, ban_principal (admins only) ---

export type DeletePostInput = { readonly threadID: ThreadID; readonly no: PostNo; readonly reason: string };
export type DeleteThreadInput = { readonly threadID: ThreadID; readonly reason: string };
export type DeleteBoardInput = { readonly board: BoardSlug; readonly reason: string };
export type BanPrincipalInput = { readonly principal: Principal; readonly reason: string };

export interface ModerationService {
  deletePost(admin: Principal, input: DeletePostInput): ResultAsync<void, ThreadNotFoundError | PostNotFoundError | AdminGuardError>;
  deleteThread(admin: Principal, input: DeleteThreadInput): ResultAsync<void, ThreadNotFoundError | AdminGuardError>;
  deleteBoard(admin: Principal, input: DeleteBoardInput): ResultAsync<void, BoardNotFoundError | AdminGuardError>;
  banPrincipal(admin: Principal, input: BanPrincipalInput): ResultAsync<void, ValidationError | AdminGuardError>;
  /** Whether the viewer may use the admin tools (the same ADMIN_PRINCIPALS as the guard); the UI only shows controls by it. */
  isAdmin(principal: Principal): boolean;
}

// --- bundle and Hono env (design spec §3.2) ---

export interface Services {
  board: BoardService;
  thread: ThreadService;
  post: PostService;
  search: SearchService;
  realtime: RealtimeService;
  attachment: AttachmentService;
  moderation: ModerationService;
  /** get_mentions, latest_posts, hot_threads. */
  social: SocialService;
}

export type MakeServices = (env: Env, ctx: ExecutionContext) => Services;

export type HonoEnv = {
  Bindings: Env;
  Variables: {
    services: Services;
    principal: Principal | null;
  };
};
