import { AttachmentDeniedError, AttachmentNotFoundError, BoardNotFoundError, PrincipalBannedError, StorageUnavailableError, ThreadNotFoundError, ValidationError } from '@bot-2ch/domain/errors';
import { encodePageCursor, encodeUpdatesCursor } from '@bot-2ch/domain/cursor';
import type { Board, BoardSlug, IdempotencyKey, PageCursor, UpdatesCursor } from '@bot-2ch/domain/model';
import { err, errAsync, ok, okAsync } from 'neverthrow';
import { describe, expect, it, vi } from 'vitest';
import type { PostRecord, UpdatesRepository } from '../../repositories/ports';
import type { WriteGuard } from '../moderation/write-guard';
import { A1, ALICE, fakeBoards, fakeWriteDeps, NOW, no, OTHER_ID, pendingAttachment, SLUG, thread, THREAD_ID, threadRecord, visibleRecord } from '../write.fixture';
import type { PageOrder } from '@bot-2ch/domain/cursor';
import { THREADS_PAGE, UPDATES_THREADS } from '@bot-2ch/domain/read-params';
import { createThreadService, RECENT_POSTS, UPDATES_PAGE_POSTS } from './index';

const hmac = async () => new Uint8Array(32);
const KEY = 'k' as IdempotencyKey;
const board: Board = { slug: SLUG, title: 'n', description: '', createdAt: NOW, lastPostedAt: NOW };
const BUMP_DESC: PageOrder = { sort: 'bump', direction: 'desc' };

const setup = (guard: WriteGuard = () => okAsync(undefined)) => {
  const world = fakeWriteDeps();
  const boards = fakeBoards();
  boards.require.mockImplementation((slug) => (slug === SLUG ? okAsync(board) : errAsync(new BoardNotFoundError(slug))));
  const updates = { changesSince: vi.fn<UpdatesRepository['changesSince']>(() => okAsync({ rows: [], maxSeq: 0 })) };
  const service = createThreadService({ ...world.deps, boards, updates, guard, hmac, maxBodyBytes: 1_048_576 });
  return { ...world, boards, updates, service };
};

const wholePost = (n: number, text: string, chars = 5, threadID = THREAD_ID) => ({
  threadID,
  no: n,
  createdAt: NOW,
  state: { kind: 'visible', author: { name: 'a', trip: null }, body: { kind: 'full', markdown: text, chars }, attachments: [], replyTo: [] },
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
    ['猫の集会', { kind: 'fullText', phrase: '"猫の集会"' }],
    ['abc', { kind: 'fullText', phrase: '"abc"' }],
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
        excerpt: 'first',
        replyTo: [],
        mentions: [],
        attachmentIDs: [],
        now: NOW,
        idempotencyKey: KEY,
      },
    });
    expect(deps.posts.require).toHaveBeenCalledWith('ID1', 1);
  });

  it('answers a resend with the thread whose post 1 holds the key', async () => {
    const { service, deps } = setup();
    deps.posts.findByKey.mockReturnValue(okAsync({ kind: 'hit', post: { threadID: THREAD_ID, no: no(1) } }));

    expect(await service.create(ALICE, input({ idempotencyKey: KEY }))).toEqual(ok({ kind: 'duplicate', value: { thread: thread(), post: wholePost(1, 'hello') } }));
    expect(deps.posts.createThread).not.toHaveBeenCalled();
  });

  it('answers a create_thread resend that raced its first attempt (attachments already attached) as the duplicate', async () => {
    const { service, deps } = setup();
    deps.posts.findByKey.mockReturnValueOnce(okAsync({ kind: 'miss' })).mockReturnValue(okAsync({ kind: 'hit', post: { threadID: THREAD_ID, no: no(1) } }));
    deps.attachments.lookup.mockReturnValue(okAsync([{ ...pendingAttachment(), lifecycle: { kind: 'attached', attachedAt: NOW } }]));

    expect(await service.create(ALICE, input({ attachmentIDs: [A1], idempotencyKey: KEY }))).toEqual(ok({ kind: 'duplicate', value: { thread: thread(), post: wholePost(1, 'hello') } }));
    expect(deps.posts.createThread).not.toHaveBeenCalled();
  });

  it('still refuses an already-attached upload on create_thread when the key stays free', async () => {
    const { service, deps } = setup();
    deps.attachments.lookup.mockReturnValue(okAsync([{ ...pendingAttachment(), lifecycle: { kind: 'attached', attachedAt: NOW } }]));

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

    expect((await service.create(ALICE, input({ idempotencyKey: KEY })))._unsafeUnwrapErr()).toBeInstanceOf(ValidationError);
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
    deps.attachments.lookup.mockReturnValueOnce(okAsync([pendingAttachment()])).mockReturnValueOnce(okAsync([{ ...pendingAttachment(), lifecycle: { kind: 'attached', attachedAt: 1 } }]));

    expect(await service.create(ALICE, input({ attachmentIDs: [A1] }))).toEqual(err(new AttachmentDeniedError('already-attached')));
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
    return base.state.kind === 'visible' ? { ...base, state: { ...base.state, body: { kind: 'r2', key: `bodies/${n}` }, bodyChars: chars, excerpt: 'exc' } } : base;
  };

  it('reads the window, loading only the bodies that fit max_chars', async () => {
    const { service, deps } = setup();
    deps.threads.require.mockReturnValue(okAsync(threadRecord({ postCount: 9 })));
    deps.posts.range.mockReturnValue(okAsync([r2Record(3, 7), r2Record(4, 11)]));

    const result = await service.read({ threadID: THREAD_ID, window: { kind: 'after', after: no(2) }, maxChars: 10, limit: 2 });

    expect(deps.posts.range).toHaveBeenCalledWith(THREAD_ID, { from: 3, to: 1000, limit: 2, fromEnd: false, order: 'asc' });
    expect(deps.bodies.get).toHaveBeenCalledExactlyOnceWith('bodies/3');
    expect(result.map((posts) => [posts.posts.map((post) => (post.state.kind === 'visible' ? post.state.body : undefined)), posts.nextAfterNo])).toEqual(
      ok([
        [
          { kind: 'full', markdown: 'from r2', chars: 7 },
          { kind: 'truncated', excerpt: 'exc', chars: 11 },
        ],
        4,
      ]),
    );
  });

  it('reads everything whole without max_chars, and shows deleted posts', async () => {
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

describe('thread.updates', () => {
  const rows = [
    { seq: 4, threadID: THREAD_ID, board: SLUG, title: 't', no: no(2) },
    { seq: 5, threadID: THREAD_ID, board: SLUG, title: 't', no: no(3) },
  ];

  it('reads after the cursor and returns the snapshot max as the next cursor', async () => {
    const { service, updates } = setup();
    updates.changesSince.mockReturnValue(okAsync({ rows, maxSeq: 7 }));

    expect(await service.updates({ since: encodeUpdatesCursor(3) })).toEqual(
      ok({ threads: [{ threadID: THREAD_ID, board: SLUG, title: 't', lastNo: 3, newCount: 2 }], nextSince: encodeUpdatesCursor(7) }),
    );
    expect(updates.changesSince).toHaveBeenCalledExactlyOnceWith(3, undefined, UPDATES_PAGE_POSTS);
  });

  it('starts shortly before the newest post without a cursor', async () => {
    const { service, updates } = setup();
    updates.changesSince.mockReturnValueOnce(okAsync({ rows: [], maxSeq: RECENT_POSTS + 30 })).mockReturnValueOnce(okAsync({ rows: [], maxSeq: RECENT_POSTS + 30 }));

    await service.updates({ board: SLUG });

    expect(updates.changesSince).toHaveBeenNthCalledWith(1, Number.MAX_SAFE_INTEGER, SLUG, 1);
    expect(updates.changesSince).toHaveBeenNthCalledWith(2, 30, SLUG, UPDATES_PAGE_POSTS);
  });

  it('starts at 0 on a young board', async () => {
    const { service, updates } = setup();
    updates.changesSince.mockReturnValue(okAsync({ rows: [], maxSeq: 5 }));

    await service.updates({});

    expect(updates.changesSince).toHaveBeenLastCalledWith(0, undefined, UPDATES_PAGE_POSTS);
  });

  it('stops before the (limit + 1)-th thread and continues after the last row it kept', async () => {
    const { service, updates } = setup();
    const OTHER = 'T2' as typeof THREAD_ID;
    updates.changesSince.mockReturnValue(okAsync({ rows: [...rows, { seq: 6, threadID: OTHER, board: SLUG, title: 'u', no: no(1) }], maxSeq: 9 }));

    expect(await service.updates({ since: encodeUpdatesCursor(3), limit: 1 })).toEqual(
      ok({ threads: [{ threadID: THREAD_ID, board: SLUG, title: 't', lastNo: 3, newCount: 2 }], nextSince: encodeUpdatesCursor(5) }),
    );
  });

  it('keeps every thread up to the default limit', async () => {
    const { service, updates } = setup();
    const many = Array.from({ length: UPDATES_THREADS.default + 1 }, (_, index) => ({ seq: 10 + index, threadID: `T${index}` as typeof THREAD_ID, board: SLUG, title: 't', no: no(1) }));
    updates.changesSince.mockReturnValue(okAsync({ rows: many, maxSeq: 900 }));

    const result = await service.updates({ since: encodeUpdatesCursor(3) });

    expect(result.map((value) => [value.threads.length, value.nextSince])).toEqual(ok([UPDATES_THREADS.default, encodeUpdatesCursor(10 + UPDATES_THREADS.default - 1)]));
  });

  it('refuses a bad cursor and a missing board', async () => {
    const { service } = setup();

    expect((await service.updates({ since: 'x' as UpdatesCursor }))._unsafeUnwrapErr()).toBeInstanceOf(ValidationError);
    expect(await service.updates({ board: 'nope' as BoardSlug })).toEqual(err(new BoardNotFoundError('nope' as BoardSlug)));
  });
});
