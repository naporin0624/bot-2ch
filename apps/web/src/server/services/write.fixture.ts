import { AttachmentNotFoundError, BoardNotFoundError, PostNotFoundError, ThreadNotFoundError } from '@bot-2ch/domain/errors';
import type { AttachmentID, BoardSlug, PostNo, Principal, Thread, ThreadID } from '@bot-2ch/domain/model';
import { errAsync, okAsync } from 'neverthrow';
import { vi } from 'vitest';
import type {
  AttachmentRecord,
  AttachmentRepository,
  BodyStore,
  BoardRepository,
  FileListing,
  ModerationRepository,
  PostRecord,
  PostRepository,
  ThreadRecord,
  ThreadRepository,
} from '../repositories/ports';
import type { WriteDeps } from './post/writer';

// Repository doubles for the service tests: every method is a typed vi.fn with a harmless default.

export const NOW = 1_700_000_000_000;
export const ALICE = 'alice' as Principal;
export const BOB = 'bob' as Principal;
export const SLUG = 'news' as BoardSlug;
export const THREAD_ID = '01JFZ8Y3X5K7M9N0P1Q2R3S4TA' as ThreadID;
export const OTHER_ID = '01JFZ8Y3X5K7M9N0P1Q2R3S4TB' as ThreadID;
export const A1 = '01JFZ8Y3X5K7M9N0P1Q2R3S4A1' as AttachmentID;
export const no = (n: number) => n as PostNo;

export const thread = (fields: Partial<Thread> = {}): Thread => ({
  id: THREAD_ID,
  board: SLUG,
  title: 't',
  createdAt: NOW,
  lastPostedAt: NOW,
  postCount: 1,
  state: { kind: 'open' },
  ...fields,
});

export const threadRecord = (fields: Partial<Thread> = {}, purge: ThreadRecord['purge'] = 'requested'): ThreadRecord => ({ thread: thread(fields), purge });

export const visibleRecord = (n: number, text = 'hello', threadID: ThreadID = THREAD_ID): PostRecord => ({
  threadID,
  no: no(n),
  createdAt: NOW,
  state: { kind: 'visible', author: { name: 'a', trip: null }, body: { kind: 'inline', text }, bodyChars: Array.from(text).length, excerpt: text.slice(0, 3), attachments: [], replyTo: [] },
});

export const pendingAttachment = (id: AttachmentID = A1, by: Principal = ALICE, expiresAt = NOW + 1): AttachmentRecord => ({
  id,
  r2Key: `files/${id}`,
  lifecycle: { kind: 'pending', expiresAt, uploadedBy: by },
  attachment: { id, kind: 'file', filename: 'f', mime: 'application/octet-stream', bytes: 1, sha256: 's', createdAt: NOW, state: { kind: 'pending', expiresAt } },
});

export const fakeBoards = (): { [K in keyof BoardRepository]: ReturnType<typeof vi.fn<BoardRepository[K]>> } => ({
  list: vi.fn<BoardRepository['list']>(() => okAsync([])),
  require: vi.fn<BoardRepository['require']>((slug) => errAsync(new BoardNotFoundError(slug))),
  insert: vi.fn<BoardRepository['insert']>(() => okAsync('inserted')),
  requireAny: vi.fn<BoardRepository['requireAny']>((slug) => errAsync(new BoardNotFoundError(slug))),
});

export const fakeThreads = () => ({
  list: vi.fn<ThreadRepository['list']>(() => okAsync([])),
  require: vi.fn<ThreadRepository['require']>((threadID) => (threadID === THREAD_ID ? okAsync(threadRecord()) : errAsync(new ThreadNotFoundError(threadID)))),
});

export const fakePosts = () => ({
  findByKey: vi.fn<PostRepository['findByKey']>(() => okAsync({ kind: 'miss' })),
  append: vi.fn<PostRepository['append']>(() => okAsync({ kind: 'appended', no: no(2) })),
  createThread: vi.fn<PostRepository['createThread']>(() => okAsync({ kind: 'created' })),
  require: vi.fn<PostRepository['require']>((threadID, n) => okAsync(visibleRecord(n, 'hello', threadID))),
  range: vi.fn<PostRepository['range']>(() => okAsync([])),
});

export const fakeAttachments = () => ({
  insert: vi.fn<AttachmentRepository['insert']>(() => okAsync(undefined)),
  require: vi.fn<AttachmentRepository['require']>((id) => errAsync(new AttachmentNotFoundError(id))),
  lookup: vi.fn<AttachmentRepository['lookup']>((ids) => okAsync(ids.map((id) => pendingAttachment(id)))),
  ofPost: vi.fn<AttachmentRepository['ofPost']>(() => okAsync([])),
  ofThread: vi.fn<AttachmentRepository['ofThread']>(() => okAsync([])),
  save: vi.fn<AttachmentRepository['save']>(() => okAsync(true)),
  listExpired: vi.fn<AttachmentRepository['listExpired']>(() => okAsync([])),
  listObjectRequested: vi.fn<AttachmentRepository['listObjectRequested']>(() => okAsync([])),
});

export const fakeBodies = () => ({
  put: vi.fn<BodyStore['put']>(() => okAsync(undefined)),
  get: vi.fn<BodyStore['get']>(() => okAsync('from r2')),
  delete: vi.fn<BodyStore['delete']>(() => okAsync(undefined)),
  list: vi.fn<BodyStore['list']>(() => okAsync({ objects: [], more: false })),
  referenced: vi.fn<BodyStore['referenced']>(() => okAsync(new Set<string>())),
  readMark: vi.fn<BodyStore['readMark']>(() => okAsync(undefined)),
  writeMark: vi.fn<BodyStore['writeMark']>(() => okAsync(undefined)),
});

export const fakeFileListing = () => ({
  list: vi.fn<FileListing['list']>(() => okAsync({ objects: [], more: false })),
  owned: vi.fn<FileListing['owned']>(() => okAsync(new Set<string>())),
  readMark: vi.fn<FileListing['readMark']>(() => okAsync(undefined)),
  writeMark: vi.fn<FileListing['writeMark']>(() => okAsync(undefined)),
});

export const fakeModeration = () => ({
  isBanned: vi.fn<ModerationRepository['isBanned']>(() => okAsync(false)),
  ban: vi.fn<ModerationRepository['ban']>(() => okAsync(undefined)),
  deletePost: vi.fn<ModerationRepository['deletePost']>(() => okAsync(true)),
  deleteThread: vi.fn<ModerationRepository['deleteThread']>(() => okAsync(true)),
  deleteBoard: vi.fn<ModerationRepository['deleteBoard']>(() => okAsync([])),
  markPurged: vi.fn<ModerationRepository['markPurged']>(() => okAsync(undefined)),
  listUnpurged: vi.fn<ModerationRepository['listUnpurged']>(() => okAsync([])),
});

export const missingPost = (threadID: ThreadID, n: number) => errAsync(new PostNotFoundError(threadID, no(n)));

/** WriteDeps over fresh doubles; `deferred` collects what went to waitUntil. */
export const fakeWriteDeps = () => {
  let deferred: readonly Promise<unknown>[] = [];
  let ids = 0;
  const deps = {
    threads: fakeThreads(),
    posts: fakePosts(),
    attachments: fakeAttachments(),
    bodies: fakeBodies(),
    newID: () => {
      ids = ids + 1;
      return `ID${ids}`;
    },
    now: () => NOW,
    defer: (promise: Promise<unknown>) => {
      deferred = [...deferred, promise];
    },
  } satisfies WriteDeps;
  return { deps, deferred: () => deferred };
};
