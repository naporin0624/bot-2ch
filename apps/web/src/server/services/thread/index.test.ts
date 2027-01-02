import {
  AttachmentDeniedError,
  IdempotencyKeyInUseError,
  AttachmentNotFoundError,
  BoardNotFoundError,
  PrincipalBannedError,
  StorageQuotaExceededError,
  StorageUnavailableError,
  ThreadNotFoundError,
  ValidationError,
} from '@bot-2ch/domain/errors';
import { encodePageCursor, encodeUpdatesCursor } from '@bot-2ch/domain/cursor';
import type { Board, BoardSlug, IdempotencyKey, PageCursor, Trip, UpdatesCursor } from '@bot-2ch/domain/model';
import type { PostFact } from '@bot-2ch/domain/question';
import { encodeUpdatesToken } from '@bot-2ch/domain/updates-token';
import { err, errAsync, ok, okAsync, ResultAsync } from 'neverthrow';
import { describe, expect, it, vi } from 'vitest';
import type { MentionRow, PostRecord, UpdatesRepository } from '../../repositories/ports';
import type { ThreadOutlineRepository } from '../../repositories/thread-digest-port';
import type { WriteGuard } from '../moderation/write-guard';
import type { UpdatesInput } from '../types';
import { A1, ALICE, fakeBoards, fakeWriteDeps, NOW, no, OTHER_ID, pendingAttachment, QUOTA_BYTES, SLUG, thread, THREAD_ID, threadRecord, visibleRecord } from '../write.fixture';
import type { PageOrder } from '@bot-2ch/domain/cursor';
import { DEFAULT_READ_MAX_CHARS } from '@bot-2ch/domain/limits';
import { THREADS_PAGE, UPDATES_THREADS } from '@bot-2ch/domain/read-params';
import { createThreadService, RECENT_POSTS, UPDATES_PAGE_POSTS } from './index';
import { CALLS_PAGE } from './window';

const hmac = async () => new Uint8Array(32);
const KEY = 'k' as IdempotencyKey;
const board: Board = { slug: SLUG, title: 'n', description: '', createdAt: NOW, lastPostedAt: NOW };
const BUMP_DESC: PageOrder = { sort: 'bump', direction: 'desc' };

const setup = (guard: WriteGuard = () => okAsync(undefined)) => {
  const world = fakeWriteDeps();
  const boards = fakeBoards();
  boards.require.mockImplementation((slug) => (slug === SLUG ? okAsync(board) : errAsync(new BoardNotFoundError(slug))));
  const updates = { whatsNew: vi.fn<UpdatesRepository['whatsNew']>(() => okAsync({ rows: [], calls: [], maxSeq: 0 })) };
  const outlines = { startOf: vi.fn<ThreadOutlineRepository['startOf']>(() => okAsync(undefined)) };
  const service = createThreadService({ ...world.deps, boards, updates, outlines, guard, hmac, maxBodyBytes: 1_048_576 });
  return { ...world, boards, updates, outlines, service };
};

const wholePost = (n: number, text: string, chars = 5, threadID = THREAD_ID, textChars = chars) => ({
  threadID,
  no: n,
  createdAt: NOW,
  state: { kind: 'visible', author: { name: 'a', trip: null }, body: { kind: 'full', markdown: text, chars, textChars }, attachments: [], replyTo: [], correctedBy: [] },
});

describe('thread.list', () => {
  it('lists a page of a live board and keys the cursor by the sort and direction', async () => {
    const { service, deps } = setup();
    const rows = Array.from({ length: 4 }, (_, index) => thread({ id: `T${index}` as typeof THREAD_ID, createdAt: index, lastPostedAt: 100 + index }));
    deps.threads.list.mockReturnValue(okAsync(rows));

    expect((await service.list({ board: SLUG, sort: 'bump', direction: 'desc', limit: 3 })).map((page) => [page.items, page.nextCursor])).toEqual(
      ok([rows.slice(0, 3), encodePageCursor(BUMP_DESC, { at: 102, id: 'T2' })]),
    );
    expect((await service.list({ board: SLUG, sort: 'new', direction: 'asc', limit: 3 })).map((page) => page.nextCursor)).toEqual(
      ok(encodePageCursor({ sort: 'new', direction: 'asc' }, { at: 2, id: 'T2' })),
    );
    expect(deps.threads.list).toHaveBeenNthCalledWith(1, SLUG, { order: BUMP_DESC, limit: 4 });
    expect(deps.threads.list).toHaveBeenNthCalledWith(2, SLUG, { order: { sort: 'new', direction: 'asc' }, limit: 4 });
  });

  it('reads one more than the default page without a limit', async () => {
    const { service, deps } = setup();

    await service.list({ board: SLUG, sort: 'bump', direction: 'desc' });

    expect(deps.threads.list).toHaveBeenCalledWith(SLUG, { order: BUMP_DESC, limit: THREADS_PAGE.default + 1 });
  });

  it('passes the decoded cursor', async () => {
    const { service, deps } = setup();

    await service.list({ board: SLUG, sort: 'bump', direction: 'desc', cursor: encodePageCursor(BUMP_DESC, { at: 3, id: 'X' }) });

    expect(deps.threads.list).toHaveBeenCalledWith(SLUG, { order: BUMP_DESC, after: { at: 3, id: 'X' }, limit: THREADS_PAGE.default + 1 });
  });

  it.each([
    ['猫の集会', { kind: 'fullText', needle: '猫の集会' }],
    ['abc', { kind: 'fullText', needle: 'abc' }],
    ['  ab ', { kind: 'substring', pattern: '%ab%' }],
    ['5%', { kind: 'substring', pattern: '%5\\%%' }],
  ])('filters by the title %j', async (query, title) => {
    const { service, deps } = setup();

    await service.list({ board: SLUG, sort: 'bump', direction: 'desc', query });

    expect(deps.threads.list).toHaveBeenCalledWith(SLUG, { order: BUMP_DESC, limit: THREADS_PAGE.default + 1, title });
  });

  it('refuses a missing board, a bad cursor, a cursor of another order and a blank query', async () => {
    const { service, deps } = setup();
    const base = { board: SLUG, sort: 'bump', direction: 'desc' } as const;

    expect(await service.list({ ...base, board: 'nope' as BoardSlug })).toEqual(err(new BoardNotFoundError('nope' as BoardSlug)));
    expect((await service.list({ ...base, cursor: 'bad' as PageCursor }))._unsafeUnwrapErr()).toBeInstanceOf(ValidationError);
    expect((await service.list({ ...base, direction: 'asc', cursor: encodePageCursor(BUMP_DESC, { at: 3, id: 'X' }) }))._unsafeUnwrapErr()).toBeInstanceOf(ValidationError);
    expect(await service.list({ ...base, query: '  ' })).toEqual(err(new ValidationError([{ path: 'query', message: 'query is empty' }])));
    expect(deps.threads.list).not.toHaveBeenCalled();
  });
});

describe('thread.opening', () => {
  it('reads the start of post 1, one character more than it shows, with what corrects it', async () => {
    const { service, outlines } = setup();
    outlines.startOf.mockReturnValue(okAsync({ excerpt: '猫の話をするスレ', correctedBy: [no(3)] }));

    expect(await service.opening(THREAD_ID)).toEqual(ok({ no: 1, excerpt: '猫の話をするスレ', truncated: false, correctedBy: [3] }));
    expect(outlines.startOf).toHaveBeenCalledExactlyOnceWith(THREAD_ID, 1, 201);
  });

  it('has none when post 1 is deleted or has no text', async () => {
    const { service, outlines } = setup();

    expect(await service.opening(THREAD_ID)).toEqual(ok(undefined));
    outlines.startOf.mockReturnValue(okAsync({ excerpt: '', correctedBy: [] }));
    expect(await service.opening(THREAD_ID)).toEqual(ok(undefined));
  });

  it('fails when D1 does', async () => {
    const { service, outlines } = setup();
    const down = new StorageUnavailableError();
    outlines.startOf.mockReturnValue(errAsync(down));

    expect(await service.opening(THREAD_ID)).toEqual(err(down));
  });
});

describe('thread.get', () => {
  it('reads a live thread and hides a deleted one', async () => {
    const { service, deps } = setup();

    expect(await service.get(THREAD_ID)).toEqual(ok(thread()));
    deps.threads.require.mockReturnValue(okAsync(threadRecord({ state: { kind: 'deleted', deletedAt: 1 } })));
    expect(await service.get(THREAD_ID)).toEqual(err(new ThreadNotFoundError(THREAD_ID)));
  });
});

describe('thread.create', () => {
  const input = (fields: Record<string, unknown> = {}) => ({ board: SLUG, title: 'スレ', author: 'a', body: 'first', attachmentIDs: [], ...fields });

  it('embeds post 1 of a thread it created, and nothing for one it did not', async () => {
    const { service, deps } = setup();

    await service.create(ALICE, input());
    expect(deps.embedLater).toHaveBeenCalledExactlyOnceWith({ threadID: 'ID1', no: 1 });

    deps.posts.createThread.mockReturnValue(okAsync({ kind: 'boardMissing' }));
    await service.create(ALICE, input());
    expect(deps.embedLater).toHaveBeenCalledOnce();
  });

  it('creates the thread with post 1 under a fresh id and answers both', async () => {
    const { service, deps } = setup();
    deps.threads.require.mockReturnValue(okAsync(threadRecord({ id: 'ID1' as typeof THREAD_ID })));
    deps.posts.require.mockImplementation((threadID, n) => okAsync(visibleRecord(n, 'hello', threadID)));

    const result = await service.create(ALICE, input({ idempotencyKey: KEY }));

    expect(result).toEqual(ok({ kind: 'created', value: { thread: thread({ id: 'ID1' as typeof THREAD_ID }), post: wholePost(1, 'first', 5, 'ID1' as typeof THREAD_ID) } }));
    expect(deps.posts.createThread).toHaveBeenCalledWith({
      id: 'ID1',
      board: SLUG,
      title: 'スレ',
      post: {
        principal: ALICE,
        author: { name: 'a', trip: null },
        body: { kind: 'inline', text: 'first' },
        bodyChars: 5,
        textChars: 5,
        searchText: null,
        excerpt: 'first',
        replyTo: [],
        corrects: [],
        mentions: [],
        attachmentIDs: [],
        now: NOW,
        idempotencyKey: KEY,
      },
    });
    expect(deps.posts.require).toHaveBeenCalledWith('ID1', 1);
  });

  it('keeps the rules the thread starts with, and does not ask them of post 1', async () => {
    const { service, deps } = setup();
    deps.threads.require.mockReturnValue(okAsync(threadRecord()));
    const rules = [
      { type: 'text', props: { text: 'one track per post' } },
      { type: 'link', props: { domains: ['music.example'] } },
    ];

    expect((await service.create(ALICE, input({ rules }))).isOk()).toBe(true);
    expect(deps.posts.createThread).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ rules }));

    await service.create(ALICE, input());
    expect(deps.posts.createThread.mock.calls[1]?.[0]).not.toHaveProperty('rules');
  });

  it('marks the first post as a question, under a trip only', async () => {
    const { service, deps } = setup();
    deps.threads.require.mockReturnValue(okAsync(threadRecord({ id: 'ID1' as typeof THREAD_ID })));
    deps.posts.require.mockImplementation((threadID, n) => okAsync(visibleRecord(n, 'hello', threadID)));

    expect((await service.create(ALICE, input({ question: true })))._unsafeUnwrapErr()).toBeInstanceOf(ValidationError);
    expect(deps.posts.createThread).not.toHaveBeenCalled();
    expect((await service.create(ALICE, input({ author: 'a#a-long-secret', question: true }))).isOk()).toBe(true);
    expect(deps.posts.createThread).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ post: expect.objectContaining({ question: true }) }));
  });

  it('refuses a broken ui fence in the first post and writes nothing', async () => {
    const { service, deps } = setup();

    const result = await service.create(ALICE, input({ body: '```ui\n{\n```' }));

    expect(result._unsafeUnwrapErr()).toBeInstanceOf(ValidationError);
    expect(deps.bodies.put).not.toHaveBeenCalled();
    expect(deps.posts.createThread).not.toHaveBeenCalled();
  });

  it('answers a resend with the thread whose post 1 holds the key', async () => {
    const { service, deps } = setup();
    deps.posts.findByKey.mockReturnValue(okAsync({ kind: 'hit', post: { threadID: THREAD_ID, no: no(1) } }));

    expect(await service.create(ALICE, input({ idempotencyKey: KEY }))).toEqual(ok({ kind: 'duplicate', value: { thread: thread(), post: wholePost(1, 'hello') } }));
    expect(deps.posts.createThread).not.toHaveBeenCalled();
  });

  describe('a first post over 64 KiB', () => {
    const long = 'x'.repeat(65 * 1024);
    const over = { kind: 'overQuota', usedBytes: 940_000 } as const;

    it('goes to R2 with its size and the storage quota', async () => {
      const { service, deps, deferred } = setup();
      deps.threads.require.mockReturnValue(okAsync(threadRecord()));

      expect((await service.create(ALICE, input({ body: long }))).isOk()).toBe(true);
      expect(deps.posts.createThread.mock.calls[0]?.[0].post.body).toEqual({ kind: 'r2', key: 'bodies/ID2', bytes: 65 * 1024, quota: { quotaBytes: QUOTA_BYTES } });
      expect(deferred()).toEqual([]);
    });

    it('is refused over the storage quota, and the staged body deleted', async () => {
      const { service, deps, deferred } = setup();
      deps.posts.createThread.mockReturnValue(okAsync(over));

      expect(await service.create(ALICE, input({ body: long, idempotencyKey: KEY }))).toEqual(err(new StorageQuotaExceededError(940_000, QUOTA_BYTES, 65 * 1024)));
      await Promise.allSettled(deferred());
      expect(deps.posts.findByKey).toHaveBeenCalledTimes(2);
      expect(deps.bodies.delete).toHaveBeenCalledExactlyOnceWith('bodies/ID2');
    });

    it('is refused to a principal banned since the write began, and the staged body deleted', async () => {
      const { service, deps, deferred } = setup();
      deps.posts.createThread.mockReturnValue(okAsync({ kind: 'banned' }));

      expect(await service.create(ALICE, input({ body: long }))).toEqual(err(new PrincipalBannedError(ALICE)));
      await Promise.allSettled(deferred());
      expect(deps.bodies.delete).toHaveBeenCalledExactlyOnceWith('bodies/ID2');
    });

    it('is the duplicate when its first attempt used up the quota', async () => {
      const { service, deps } = setup();
      deps.posts.createThread.mockReturnValue(okAsync(over));
      deps.posts.findByKey.mockReturnValueOnce(okAsync({ kind: 'miss' })).mockReturnValue(okAsync({ kind: 'hit', post: { threadID: THREAD_ID, no: no(1) } }));

      expect((await service.create(ALICE, input({ body: long, idempotencyKey: KEY }))).map((outcome) => [outcome.kind, outcome.value.thread.id])).toEqual(ok(['duplicate', THREAD_ID]));
    });
  });

  it('answers a create_thread resend that raced its first attempt (attachments already attached) as the duplicate', async () => {
    const { service, deps } = setup();
    deps.posts.findByKey.mockReturnValueOnce(okAsync({ kind: 'miss' })).mockReturnValue(okAsync({ kind: 'hit', post: { threadID: THREAD_ID, no: no(1) } }));
    deps.attachments.lookup.mockReturnValue(okAsync([{ ...pendingAttachment(), lifecycle: { kind: 'attached', attachedAt: NOW, retainUntil: null } }]));

    expect(await service.create(ALICE, input({ attachmentIDs: [A1], idempotencyKey: KEY }))).toEqual(ok({ kind: 'duplicate', value: { thread: thread(), post: wholePost(1, 'hello') } }));
    expect(deps.posts.createThread).not.toHaveBeenCalled();
  });

  it('still refuses an already-attached upload on create_thread when the key stays free', async () => {
    const { service, deps } = setup();
    deps.attachments.lookup.mockReturnValue(okAsync([{ ...pendingAttachment(), lifecycle: { kind: 'attached', attachedAt: NOW, retainUntil: null } }]));

    expect(await service.create(ALICE, input({ attachmentIDs: [A1], idempotencyKey: KEY }))).toEqual(err(new AttachmentDeniedError('already-attached')));
    expect(await service.create(ALICE, input({ attachmentIDs: [A1] }))).toEqual(err(new AttachmentDeniedError('already-attached')));
    expect(deps.posts.findByKey).toHaveBeenCalledTimes(2);
  });

  it('does not look the key up again on create_thread for other attachment errors', async () => {
    const { service, deps } = setup();
    deps.attachments.lookup.mockReturnValue(okAsync([]));

    expect((await service.create(ALICE, input({ attachmentIDs: [A1], idempotencyKey: KEY })))._unsafeUnwrapErr()).toBeInstanceOf(AttachmentNotFoundError);
    expect(deps.posts.findByKey).toHaveBeenCalledTimes(1);
  });

  it('refuses a key held by a later post', async () => {
    const { service, deps } = setup();
    deps.posts.findByKey.mockReturnValue(okAsync({ kind: 'hit', post: { threadID: THREAD_ID, no: no(2) } }));

    const error = (await service.create(ALICE, input({ idempotencyKey: KEY })))._unsafeUnwrapErr();
    expect(error).toBeInstanceOf(IdempotencyKeyInUseError);
    expect(error).toMatchObject({ threadID: THREAD_ID, no: no(2) });
  });

  it('refuses a missing or deleted board', async () => {
    const { service, deps } = setup();
    deps.posts.createThread.mockReturnValue(okAsync({ kind: 'boardMissing' }));

    expect(await service.create(ALICE, input())).toEqual(err(new BoardNotFoundError(SLUG)));
  });

  it('answers duplicate when the key was taken during the batch', async () => {
    const { service, deps } = setup();
    deps.posts.createThread.mockReturnValue(okAsync({ kind: 'keyTaken' }));
    deps.posts.findByKey.mockReturnValueOnce(okAsync({ kind: 'miss' })).mockReturnValueOnce(okAsync({ kind: 'hit', post: { threadID: OTHER_ID, no: no(1) } }));
    deps.threads.require.mockReturnValue(okAsync(threadRecord({ id: OTHER_ID })));

    expect((await service.create(ALICE, input({ idempotencyKey: KEY }))).map((outcome) => [outcome.kind, outcome.value.thread.id])).toEqual(ok(['duplicate', OTHER_ID]));
  });

  it('gives up with a retryable error when the key is free again after a rollback', async () => {
    const { service, deps } = setup();
    deps.posts.createThread.mockReturnValue(okAsync({ kind: 'keyTaken' }));

    const error = (await service.create(ALICE, input({ idempotencyKey: KEY })))._unsafeUnwrapErr();
    expect(error).toBeInstanceOf(StorageUnavailableError);
    expect(error.cause).toEqual(new Error('write conflicted twice; retry'));
    expect(deps.posts.createThread).toHaveBeenCalledOnce();
  });

  it('explains a rolled-back attachment', async () => {
    const { service, deps } = setup();
    deps.posts.createThread.mockReturnValue(okAsync({ kind: 'attachmentRejected' }));
    deps.attachments.lookup
      .mockReturnValueOnce(okAsync([pendingAttachment()]))
      .mockReturnValueOnce(okAsync([{ ...pendingAttachment(), lifecycle: { kind: 'attached', attachedAt: 1, retainUntil: null } }]));

    expect(await service.create(ALICE, input({ attachmentIDs: [A1] }))).toEqual(err(new AttachmentDeniedError('already-attached')));
  });

  describe('from a post of another thread', () => {
    const branchFrom = { threadID: OTHER_ID, no: no(3) };
    const refusalOf = async (facts: readonly PostFact[], fields: Record<string, unknown> = { branchFrom }) => {
      const { service, deps } = setup();
      deps.posts.createThread.mockReturnValue(okAsync({ kind: 'sourceRejected' }));
      deps.posts.postFacts.mockReturnValue(okAsync(facts));
      return { error: (await service.create(ALICE, input(fields)))._unsafeUnwrapErr(), deps };
    };

    it('writes the link with the thread, and reads nothing about the source before', async () => {
      const { service, deps } = setup();
      deps.threads.require.mockReturnValue(okAsync(threadRecord()));

      expect((await service.create(ALICE, input({ branchFrom }))).isOk()).toBe(true);
      await service.create(ALICE, input());

      expect(deps.posts.createThread.mock.calls[0]?.[0]).toMatchObject({ branchFrom });
      expect(deps.posts.createThread.mock.calls[1]?.[0]).not.toHaveProperty('branchFrom');
      expect(deps.posts.postFacts).not.toHaveBeenCalled();
    });

    it('explains a source that is gone', async () => {
      const { error, deps } = await refusalOf([]);

      expect(error).toBeInstanceOf(ValidationError);
      expect(error).toMatchObject({ issues: [{ path: 'branch_from', message: expect.stringContaining('does not exist') }] });
      expect(deps.posts.postFacts).toHaveBeenCalledExactlyOnceWith([branchFrom]);
    });

    it.each([
      ['looks live again', { branchFrom }],
      ['was never named', {}],
    ])('asks for a retry when the source %s', async (_name, fields) => {
      const { error } = await refusalOf([{ ...branchFrom, trip: null, question: false, live: true, answers: 0, answerOf: 0 }], fields);

      expect(error).toBeInstanceOf(StorageUnavailableError);
      expect(error.cause).toEqual(new Error('the source of the branch changed during the write'));
    });
  });

  it('stages a long body and deletes it when the thread is not created', async () => {
    const { service, deps, deferred } = setup();
    deps.posts.createThread.mockReturnValue(okAsync({ kind: 'boardMissing' }));
    const long = 'y'.repeat(70_000);

    await service.create(ALICE, input({ body: long }));
    await Promise.allSettled(deferred());

    expect(deps.bodies.put).toHaveBeenCalledWith('bodies/ID2', long);
    expect(deps.bodies.delete).toHaveBeenCalledWith('bodies/ID2');
  });

  it('deletes a staged long body when the write turns out to be a resend', async () => {
    const { service, deps, deferred } = setup();
    deps.posts.createThread.mockReturnValue(okAsync({ kind: 'keyTaken' }));
    deps.posts.findByKey.mockReturnValueOnce(okAsync({ kind: 'miss' })).mockReturnValueOnce(okAsync({ kind: 'hit', post: { threadID: THREAD_ID, no: no(1) } }));

    expect((await service.create(ALICE, input({ body: 'y'.repeat(70_000), idempotencyKey: KEY }))).map((outcome) => outcome.kind)).toEqual(ok('duplicate'));
    await Promise.allSettled(deferred());
    expect(deps.bodies.delete).toHaveBeenCalledWith('bodies/ID2');
  });

  it('keeps a long body when the thread was created but reading it back fails', async () => {
    const { service, deps, deferred } = setup();
    deps.threads.require.mockReturnValue(errAsync(new StorageUnavailableError()));

    expect((await service.create(ALICE, input({ body: 'y'.repeat(70_000) }))).isErr()).toBe(true);
    expect(deferred()).toEqual([]);
  });

  it('keeps a long body of a created thread', async () => {
    const { service, deps, deferred } = setup();
    deps.threads.require.mockReturnValue(okAsync(threadRecord({ id: 'ID1' as typeof THREAD_ID })));

    expect((await service.create(ALICE, input({ body: 'y'.repeat(70_000) }))).map((outcome) => outcome.kind)).toEqual(ok('created'));

    expect(deps.bodies.put).toHaveBeenCalledOnce();
    expect(deferred()).toEqual([]);
  });

  it('reports a thread row that vanished after the write as retryable', async () => {
    const { service, deps } = setup();
    deps.threads.require.mockReturnValue(errAsync(new ThreadNotFoundError('ID1' as typeof THREAD_ID)));
    const outage = new StorageUnavailableError();

    const error = (await service.create(ALICE, input()))._unsafeUnwrapErr();
    expect(error).toBeInstanceOf(StorageUnavailableError);
    expect(error.cause).toEqual(new ThreadNotFoundError('ID1' as typeof THREAD_ID));
    deps.threads.require.mockReturnValue(errAsync(outage));
    expect((await service.create(ALICE, input()))._unsafeUnwrapErr()).toBe(outage);
  });

  it('stops at the write guard', async () => {
    const banned = new PrincipalBannedError(ALICE);

    expect(await setup(() => errAsync(banned)).service.create(ALICE, input())).toEqual(err(banned));
  });
});

describe('thread.read', () => {
  const r2Record = (n: number, chars: number): PostRecord => {
    const base = visibleRecord(n);
    return base.state.kind === 'visible' ? { ...base, state: { ...base.state, body: { kind: 'r2', key: `bodies/${n}` }, bodyChars: chars, textChars: chars, excerpt: 'exc' } } : base;
  };

  it('reads the window, loading only the bodies that fit max_chars', async () => {
    const { service, deps } = setup();
    deps.threads.require.mockReturnValue(okAsync(threadRecord({ postCount: 9 })));
    deps.posts.range.mockReturnValue(okAsync([r2Record(3, 7), r2Record(4, 11)]));

    const result = await service.read({ threadID: THREAD_ID, window: { kind: 'after', after: no(2) }, maxChars: 10, limit: 2 });

    expect(deps.posts.range).toHaveBeenCalledWith(THREAD_ID, { from: 3, to: 1000, limit: 2, fromEnd: false, order: 'asc' });
    expect(deps.bodies.find).toHaveBeenCalledExactlyOnceWith('bodies/3');
    expect(result.map((posts) => [posts.posts.map((post) => (post.state.kind === 'visible' ? post.state.body : undefined)), posts.nextAfterNo])).toEqual(
      ok([
        [
          { kind: 'full', markdown: 'from r2', chars: 7, textChars: 7 },
          { kind: 'truncated', excerpt: 'exc', chars: 11, textChars: 11 },
        ],
        4,
      ]),
    );
  });

  it('loads the bodies of a page six at a time, and keeps the posts in order when a later body comes first', async () => {
    const { deps, service } = setup();
    const nos = Array.from({ length: 14 }, (_, index) => index + 1);
    deps.posts.range.mockReturnValue(okAsync(nos.map((n) => r2Record(n, 7))));
    let open = 0;
    let most = 0;
    deps.bodies.find.mockImplementation((key) => {
      open = open + 1;
      most = Math.max(most, open);
      return ResultAsync.fromSafePromise(
        new Promise<string>((resolve) =>
          setTimeout(
            () => {
              open = open - 1;
              resolve(key);
            },
            20 - Number(key.slice('bodies/'.length)),
          ),
        ),
      );
    });

    const page = (await service.read({ threadID: THREAD_ID, window: { kind: 'tail' } }))._unsafeUnwrap();

    expect(most).toBe(6);
    expect(page.posts.map(({ state }) => state.kind === 'visible' && state.body)).toEqual(nos.map((n) => ({ kind: 'full', markdown: `bodies/${n}`, chars: 7, textChars: 7 })));
  });

  it('shows the excerpt of a post whose body is gone from R2, and the others whole', async () => {
    const { deps, service } = setup();
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    deps.posts.range.mockReturnValue(okAsync([r2Record(1, 7), r2Record(2, 7)]));
    deps.bodies.find.mockReturnValueOnce(okAsync(undefined));

    const page = (await service.read({ threadID: THREAD_ID, window: { kind: 'tail' } }))._unsafeUnwrap();

    expect(page.posts.map(({ state }) => state.kind === 'visible' && state.body)).toEqual([
      { kind: 'truncated', excerpt: 'exc', chars: 7, textChars: 7 },
      { kind: 'full', markdown: 'from r2', chars: 7, textChars: 7 },
    ]);
    expect(logged.mock.calls).toEqual([['[thread] body object is missing', THREAD_ID, 1, 'bodies/1']]);
    logged.mockRestore();
  });

  it('fails the page when R2 cannot be read, since the bodies are still there', async () => {
    const { deps, service } = setup();
    const outage = new StorageUnavailableError();
    deps.posts.range.mockReturnValue(okAsync([r2Record(1, 7), r2Record(2, 7)]));
    deps.bodies.find.mockReturnValueOnce(errAsync(outage));

    expect(await service.read({ threadID: THREAD_ID, window: { kind: 'tail' } })).toEqual(err(outage));
  });

  it('reads bodies up to DEFAULT_READ_MAX_CHARS whole without max_chars', async () => {
    const { service, deps } = setup();
    deps.threads.require.mockReturnValue(okAsync(threadRecord({ postCount: 2 })));
    deps.posts.range.mockReturnValue(okAsync([r2Record(1, DEFAULT_READ_MAX_CHARS), r2Record(2, DEFAULT_READ_MAX_CHARS + 1)]));

    const result = await service.read({ threadID: THREAD_ID, window: { kind: 'tail' } });

    expect(deps.bodies.find).toHaveBeenCalledExactlyOnceWith('bodies/1');
    expect(result.map((posts) => posts.posts.map((post) => (post.state.kind === 'visible' ? post.state.body.kind : undefined)))).toEqual(ok(['full', 'truncated']));
  });

  it('shows deleted posts', async () => {
    const { service, deps } = setup();
    const removed: PostRecord = { threadID: THREAD_ID, no: no(2), createdAt: NOW, state: { kind: 'deleted', deletedAt: 1, reason: 'x' } };
    deps.posts.range.mockReturnValue(okAsync([visibleRecord(1, 'hello'), removed]));
    deps.threads.require.mockReturnValue(okAsync(threadRecord({ postCount: 2 })));

    expect(await service.read({ threadID: THREAD_ID, window: { kind: 'tail' } })).toEqual(
      ok({ thread: thread({ postCount: 2 }), posts: [wholePost(1, 'hello'), { threadID: THREAD_ID, no: 2, createdAt: NOW, state: removed.state }], nextAfterNo: null, nextBeforeNo: null }),
    );
  });

  it('reads newest first with order desc and gives both continuations', async () => {
    const { service, deps } = setup();
    deps.threads.require.mockReturnValue(okAsync(threadRecord({ postCount: 9 })));
    deps.posts.range.mockReturnValue(okAsync([visibleRecord(8, 'h'), visibleRecord(7, 'g')]));

    const result = await service.read({ threadID: THREAD_ID, window: { kind: 'before', before: no(9) }, limit: 2, order: 'desc' });

    expect(deps.posts.range).toHaveBeenCalledWith(THREAD_ID, { from: 1, to: 8, limit: 2, fromEnd: true, order: 'desc' });
    expect(result.map((posts) => [posts.posts.map((post) => post.no), posts.nextAfterNo, posts.nextBeforeNo])).toEqual(ok([[8, 7], 8, 7]));
  });

  it('rejects after with order desc before reading', async () => {
    const { service, deps } = setup();

    expect((await service.read({ threadID: THREAD_ID, window: { kind: 'after', after: no(2) }, order: 'desc' }))._unsafeUnwrapErr()).toBeInstanceOf(ValidationError);
    expect(deps.posts.range).not.toHaveBeenCalled();
  });

  it('hides a deleted thread', async () => {
    const { service, deps } = setup();
    deps.threads.require.mockReturnValue(okAsync(threadRecord({ state: { kind: 'deleted', deletedAt: 1 } })));

    expect(await service.read({ threadID: THREAD_ID, window: { kind: 'tail' } })).toEqual(err(new ThreadNotFoundError(THREAD_ID)));
  });
});

describe('thread.updates without some boards', () => {
  const EXCLUDED = ['agent-memory' as BoardSlug, 'dev' as BoardSlug] as const;

  it('reads without them, does not look them up, and binds them into the next token', async () => {
    const { service, updates, boards } = setup();
    updates.whatsNew.mockReturnValue(okAsync({ rows: [], calls: [], maxSeq: 7 }));

    const since = encodeUpdatesToken({ u: 3, c: 3, excludeBoards: EXCLUDED });
    const result = await service.updates({ since, excludeBoards: EXCLUDED });

    expect(result).toEqual(ok({ threads: [], calls: [], nextSince: encodeUpdatesToken({ u: 7, c: 7, excludeBoards: EXCLUDED }), hasMore: false }));
    expect(updates.whatsNew).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ from: { kind: 'at', u: 3, c: 3 }, excludeBoards: EXCLUDED }));
    expect(boards.require).not.toHaveBeenCalled();
  });

  it('refuses to drop them while paging, before it reads anything', async () => {
    const { service, updates } = setup();

    const result = await service.updates({ since: encodeUpdatesToken({ u: 3, c: 3, excludeBoards: EXCLUDED }) });

    expect(result.isErr()).toBe(true);
    expect(updates.whatsNew).not.toHaveBeenCalled();
  });
});

describe('thread.updates', () => {
  const rows = [
    { seq: 4, threadID: THREAD_ID, board: SLUG, title: 't', no: no(2), trip: null, live: true },
    { seq: 5, threadID: THREAD_ID, board: SLUG, title: 't', no: no(3), trip: null, live: true },
  ];
  const update = { threadID: THREAD_ID, board: SLUG, title: 't', lastNo: 3, newCount: 2, posters: [{ trip: null, count: 2 }], postersOmitted: 0 };
  const TRIP = 'AbCdEfGhIj' as Trip;
  const OTHER_TRIP = 'KlMnOpQrSt' as Trip;
  const call = (seq: number): MentionRow => ({ seq, threadID: THREAD_ID, board: SLUG, title: 't', no: no(seq), author: { name: 'a', trip: null }, excerpt: 'e', createdAt: NOW, kind: 'mention' });
  const calls = (count: number, from = 10) => Array.from({ length: count }, (_, index) => call(from + index));
  const PAGES = { postsLimit: UPDATES_PAGE_POSTS, callsLimit: CALLS_PAGE + 1 };

  it('reads both streams after a u1_ cursor and answers a g1_ token at the snapshot max', async () => {
    const { service, updates } = setup();
    updates.whatsNew.mockReturnValue(okAsync({ rows, calls: [], maxSeq: 7 }));

    expect(await service.updates({ since: encodeUpdatesCursor(3) })).toEqual(ok({ threads: [update], calls: [], nextSince: encodeUpdatesToken({ u: 7, c: 7 }), hasMore: false }));
    expect(updates.whatsNew).toHaveBeenCalledExactlyOnceWith({ from: { kind: 'at', u: 3, c: 3 }, ...PAGES });
  });

  it('reads u and c of a g1_ token apart', async () => {
    const { service, updates } = setup();

    await service.updates({ since: encodeUpdatesToken({ u: 9, c: 4 }) });

    expect(updates.whatsNew).toHaveBeenCalledExactlyOnceWith({ from: { kind: 'at', u: 9, c: 4 }, ...PAGES });
  });

  it('reads from since_time on a board in one call and binds the board into the token', async () => {
    const { service, updates } = setup();
    updates.whatsNew.mockReturnValue(okAsync({ rows, calls: [], maxSeq: 7 }));

    expect(await service.updates({ sinceTime: 1_766_275_200_000, board: SLUG })).toEqual(
      ok({ threads: [update], calls: [], nextSince: encodeUpdatesToken({ u: 7, c: 7, board: SLUG }), hasMore: false }),
    );
    expect(updates.whatsNew).toHaveBeenCalledExactlyOnceWith({ from: { kind: 'time', at: 1_766_275_200_000 }, board: SLUG, ...PAGES });
  });

  it('starts RECENT_POSTS before the newest post without a cursor, in the one read', async () => {
    const { service, updates } = setup();

    await service.updates({ board: SLUG });

    expect(RECENT_POSTS).toBe(100);
    expect(updates.whatsNew).toHaveBeenCalledExactlyOnceWith({ from: { kind: 'recent', posts: RECENT_POSTS }, board: SLUG, ...PAGES });
  });

  it('returns the calls of the trip and binds the trip into the token', async () => {
    const { service, updates } = setup();
    updates.whatsNew.mockReturnValue(okAsync({ rows: [], calls: calls(3), maxSeq: 20 }));

    expect(await service.updates({ since: encodeUpdatesCursor(3), trip: TRIP })).toEqual(
      ok({ threads: [], calls: calls(3), nextSince: encodeUpdatesToken({ u: 20, c: 20, trip: TRIP }), hasMore: false }),
    );
    expect(updates.whatsNew).toHaveBeenCalledExactlyOnceWith({ from: { kind: 'at', u: 3, c: 3 }, trip: TRIP, ...PAGES });
  });

  it('keeps the trip of the token when the call leaves it out', async () => {
    const { service, updates } = setup();

    await service.updates({ since: encodeUpdatesToken({ u: 9, c: 4, trip: TRIP }) });

    expect(updates.whatsNew).toHaveBeenCalledExactlyOnceWith({ from: { kind: 'at', u: 9, c: 4 }, trip: TRIP, ...PAGES });
  });

  it('returns CALLS_PAGE calls of the CALLS_PAGE + 1 read, continues the calls after the last one returned and has more', async () => {
    const { service, updates } = setup();
    updates.whatsNew.mockReturnValue(okAsync({ rows: [], calls: calls(CALLS_PAGE + 1), maxSeq: 900 }));

    expect(await service.updates({ since: encodeUpdatesCursor(3), trip: TRIP })).toEqual(
      ok({ threads: [], calls: calls(CALLS_PAGE), nextSince: encodeUpdatesToken({ u: 900, c: 10 + CALLS_PAGE - 1, trip: TRIP }), hasMore: true }),
    );
  });

  it('stops before the (limit + 1)-th thread, continues after the last row it kept and has more, while the calls reach the max', async () => {
    const { service, updates } = setup();
    const OTHER = 'T2' as typeof THREAD_ID;
    updates.whatsNew.mockReturnValue(okAsync({ rows: [...rows, { seq: 6, threadID: OTHER, board: SLUG, title: 'u', no: no(1), trip: null, live: true }], calls: calls(2), maxSeq: 9 }));

    expect(await service.updates({ since: encodeUpdatesCursor(3), trip: TRIP, limit: 1 })).toEqual(
      ok({ threads: [update], calls: calls(2), nextSince: encodeUpdatesToken({ u: 5, c: 9, trip: TRIP }), hasMore: true }),
    );
  });

  const mine = (seq: number, thread = THREAD_ID) => ({ seq, threadID: thread, board: SLUG, title: 't', no: no(seq), trip: TRIP, live: true });

  it('leaves out the threads only the trip wrote in, moves past them and keeps saying so in the token', async () => {
    const { service, updates } = setup();
    updates.whatsNew.mockReturnValue(okAsync({ rows: [mine(4)], calls: calls(1), maxSeq: 9 }));

    const result = await service.updates({ since: encodeUpdatesCursor(3), trip: TRIP, excludeOwn: true });

    expect(result).toEqual(ok({ threads: [], calls: calls(1), nextSince: encodeUpdatesToken({ u: 9, c: 9, trip: TRIP, excludeOwn: true }), hasMore: false }));
    expect(updates.whatsNew).toHaveBeenCalledExactlyOnceWith({ from: { kind: 'at', u: 3, c: 3 }, trip: TRIP, ...PAGES });
  });

  it('goes by the token alone, and lists the thread without exclude_own', async () => {
    const { service, updates } = setup();
    updates.whatsNew.mockReturnValue(okAsync({ rows: [mine(4)], calls: [], maxSeq: 9 }));

    const threadsAfter = async (input: UpdatesInput) => (await service.updates(input)).map((value) => value.threads.length);

    expect(await threadsAfter({ since: encodeUpdatesToken({ u: 3, c: 3, trip: TRIP, excludeOwn: true }) })).toEqual(ok(0));
    expect(await threadsAfter({ since: encodeUpdatesToken({ u: 3, c: 3, trip: TRIP }) })).toEqual(ok(1));
  });

  it('stops after a full page of own posts, not at the newest post', async () => {
    const { service, updates } = setup();
    updates.whatsNew.mockReturnValue(okAsync({ rows: Array.from({ length: UPDATES_PAGE_POSTS }, (_, index) => mine(index + 1)), calls: [], maxSeq: 900 }));

    expect(await service.updates({ trip: TRIP, excludeOwn: true })).toEqual(
      ok({ threads: [], calls: [], nextSince: encodeUpdatesToken({ u: UPDATES_PAGE_POSTS, c: 900, trip: TRIP, excludeOwn: true }), hasMore: true }),
    );
  });

  it('does not count the threads left out towards the limit', async () => {
    const { service, updates } = setup();
    updates.whatsNew.mockReturnValue(okAsync({ rows: [mine(1, 'T2' as typeof THREAD_ID), ...rows], calls: [], maxSeq: 5 }));

    expect((await service.updates({ trip: TRIP, excludeOwn: true, limit: 1 })).map((value) => [value.threads, value.hasMore])).toEqual(ok([[update], false]));
  });

  describe('summarize', () => {
    it('counts what updates would return, whatever the limit, without a token', async () => {
      const { service, updates } = setup();
      const other = { ...mine(6, 'T2' as typeof THREAD_ID), trip: OTHER_TRIP };
      updates.whatsNew.mockReturnValue(okAsync({ rows: [...rows, other], calls: calls(2), maxSeq: 9 }));

      expect(await service.summarize({ since: encodeUpdatesCursor(3), trip: TRIP, limit: 1 })).toEqual(
        ok({ boards: [{ board: SLUG, threads: 2, newPosts: 3 }], threads: 2, calls: 2, hasMore: false }),
      );
      expect(updates.whatsNew).toHaveBeenCalledExactlyOnceWith({ from: { kind: 'at', u: 3, c: 3 }, trip: TRIP, ...PAGES });
    });

    it('is all zeros when only the trip wrote', async () => {
      const { service, updates } = setup();
      updates.whatsNew.mockReturnValue(okAsync({ rows: [mine(4)], calls: [], maxSeq: 4 }));

      expect(await service.summarize({ trip: TRIP, excludeOwn: true })).toEqual(ok({ boards: [], threads: 0, calls: 0, hasMore: false }));
    });

    it('says null calls without a trip', async () => {
      const { service } = setup();

      expect((await service.summarize({})).map((value) => value.calls)).toEqual(ok(null));
    });

    it('has more when the posts or the calls did not fit, and counts at most a page of calls', async () => {
      const { service, updates } = setup();
      updates.whatsNew.mockReturnValueOnce(okAsync({ rows: [], calls: calls(CALLS_PAGE + 1), maxSeq: 900 }));
      updates.whatsNew.mockReturnValueOnce(okAsync({ rows: Array.from({ length: UPDATES_PAGE_POSTS }, (_, index) => mine(index + 1)), calls: [], maxSeq: 900 }));

      expect((await service.summarize({ trip: TRIP })).map((value) => [value.calls, value.hasMore])).toEqual(ok([CALLS_PAGE, true]));
      expect((await service.summarize({ trip: TRIP })).map((value) => [value.calls, value.hasMore])).toEqual(ok([0, true]));
    });

    it('refuses what updates refuses', async () => {
      const { service, updates } = setup();

      expect((await service.summarize({ excludeOwn: true }))._unsafeUnwrapErr()).toBeInstanceOf(ValidationError);
      expect((await service.summarize({ board: 'nope' as BoardSlug }))._unsafeUnwrapErr()).toBeInstanceOf(BoardNotFoundError);
      expect(updates.whatsNew).not.toHaveBeenCalled();
    });
  });

  it('keeps every thread up to the default limit', async () => {
    const { service, updates } = setup();
    const many = Array.from({ length: UPDATES_THREADS.default + 1 }, (_, index) => ({
      seq: 10 + index,
      threadID: `T${index}` as typeof THREAD_ID,
      board: SLUG,
      title: 't',
      no: no(1),
      trip: null,
      live: true,
    }));
    updates.whatsNew.mockReturnValue(okAsync({ rows: many, calls: [], maxSeq: 900 }));

    const result = await service.updates({ since: encodeUpdatesCursor(3) });

    expect(result.map((value) => [value.threads.length, value.nextSince, value.hasMore])).toEqual(
      ok([UPDATES_THREADS.default, encodeUpdatesToken({ u: 10 + UPDATES_THREADS.default - 1, c: 900 }), true]),
    );
  });

  it.each([
    ['since with since_time', { since: encodeUpdatesCursor(3), sinceTime: 1 }, 'since_time'],
    ['another trip than the token’s', { since: encodeUpdatesToken({ u: 9, c: 4, trip: TRIP }), trip: OTHER_TRIP }, 'trip'],
    ['a board with a token for all boards', { since: encodeUpdatesToken({ u: 9, c: 4 }), board: SLUG }, 'board'],
    ['no board with a board-scoped token', { since: encodeUpdatesToken({ u: 9, c: 4, board: SLUG }) }, 'board'],
    ['a broken cursor, before looking the board up', { since: 'x' as UpdatesCursor, board: 'nope' as BoardSlug }, 'since'],
  ])('refuses %s before reading', async (_name, input, path) => {
    const { service, updates, boards } = setup();

    const result = await service.updates(input);

    expect(result._unsafeUnwrapErr()).toBeInstanceOf(ValidationError);
    expect((result._unsafeUnwrapErr() as ValidationError).issues.map((issue) => issue.path)).toEqual([path]);
    expect(updates.whatsNew).not.toHaveBeenCalled();
    expect(boards.require).not.toHaveBeenCalled();
  });

  it('refuses a missing board', async () => {
    const { service, updates } = setup();

    expect(await service.updates({ board: 'nope' as BoardSlug })).toEqual(err(new BoardNotFoundError('nope' as BoardSlug)));
    expect(updates.whatsNew).not.toHaveBeenCalled();
  });
});
