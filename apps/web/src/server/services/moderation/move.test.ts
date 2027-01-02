import { BoardNotFoundError, ForbiddenError, RealtimeUnavailableError, StorageUnavailableError, ThreadAlreadyOnBoardError, ThreadMovedError, ThreadNotFoundError } from '@bot-2ch/domain/errors';
import type { BoardSlug, PostNo, Principal, ThreadID } from '@bot-2ch/domain/model';
import { err, errAsync, ok, okAsync, ResultAsync } from 'neverthrow';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { RealtimeService } from '../types';
import { ALICE, fakeBoards, fakeModeration, fakeThreads, NOW, SLUG, THREAD_ID, threadRecord } from '../write.fixture';
import { moveThread } from './move';
import { createAdminGuard } from './write-guard';

const ROOT = 'root' as Principal;
const SOURCE_ID = '01JFZ8Y3X5K7M9N0P1Q2R3S4S1' as ThreadID;
const DEV = 'dev' as BoardSlug;
const TECH = 'tech' as BoardSlug;
const INPUT = { threadID: THREAD_ID, board: DEV, reason: 'wrong board' };
const DELETED = { kind: 'deleted', deletedAt: NOW } as const;

const boardOf = (slug: BoardSlug) => ({ slug, title: '', description: '', createdAt: 0, lastPostedAt: 0 });

const setup = (liveBoards: readonly BoardSlug[] = [SLUG, DEV, TECH]) => {
  let deferred: readonly Promise<unknown>[] = [];
  const deps = {
    moderation: fakeModeration(),
    realtime: { notify: vi.fn<RealtimeService['notify']>(() => okAsync(undefined)) },
    boards: fakeBoards(),
    threads: fakeThreads(),
    admin: createAdminGuard(new Set([ROOT])),
    now: () => NOW,
    defer: (promise: Promise<unknown>) => {
      deferred = [...deferred, promise];
    },
  };
  deps.moderation.moveThread.mockReturnValue(okAsync(7));
  deps.boards.require.mockImplementation((slug) => (liveBoards.includes(slug) ? okAsync(boardOf(slug)) : errAsync(new BoardNotFoundError(slug))));
  const settle = async () => (await Promise.allSettled(deferred)).map((outcome) => outcome.status);
  return { deps, move: (admin: Principal = ROOT) => moveThread(deps, admin, INPUT), deferred: () => deferred, settle };
};

afterEach(() => {
  vi.restoreAllMocks();
});

describe('moveThread', () => {
  it('refuses a caller who is not an admin before reading anything', async () => {
    const { move, deps } = setup();

    expect(await move(ALICE)).toEqual(err(new ForbiddenError('move_thread')));
    expect(deps.threads.require).not.toHaveBeenCalled();
    expect(deps.boards.require).not.toHaveBeenCalled();
    expect(deps.moderation.moveThread).not.toHaveBeenCalled();
  });

  it('writes the move, then signals the thread as read after the write', async () => {
    const { move, deps, settle } = setup();
    deps.threads.require.mockReturnValueOnce(okAsync(threadRecord())).mockReturnValueOnce(okAsync(threadRecord({ board: DEV, postCount: 4 })));

    await move();

    expect(await settle()).toEqual(['fulfilled']);
    expect(deps.moderation.moveThread).toHaveBeenCalledExactlyOnceWith({ threadID: THREAD_ID, from: SLUG, to: DEV, reason: 'wrong board' }, ROOT, NOW);
    expect(deps.threads.require.mock.calls).toEqual([[THREAD_ID], [THREAD_ID]]);
    expect(deps.realtime.notify).toHaveBeenCalledExactlyOnceWith({ kind: 'threadMoved', from: SLUG, move: 7, thread: threadRecord({ board: DEV, postCount: 4 }).thread });
  });

  it('has the open pages of the thread it left read the post again, whose link leads to the old board', async () => {
    const { move, deps, settle } = setup();
    const branch = threadRecord({ board: DEV, branchedFrom: { threadID: SOURCE_ID, no: 3 as PostNo, board: SLUG, title: 'source' } });
    deps.threads.require.mockReturnValueOnce(okAsync(threadRecord())).mockReturnValueOnce(okAsync(branch));

    await move();
    await settle();

    expect(deps.realtime.notify.mock.calls).toEqual([[{ kind: 'threadMoved', from: SLUG, move: 7, thread: branch.thread }], [{ kind: 'postRelinked', threadID: SOURCE_ID, no: 3 }]]);
  });

  it('answers from and to', async () => {
    const { move } = setup();

    expect(await move()).toEqual(ok({ from: SLUG, to: DEV }));
  });

  it('keeps this move’s number when the thread has moved again by the read after the write', async () => {
    const { move, deps, settle } = setup();
    deps.threads.require.mockReturnValueOnce(okAsync(threadRecord())).mockReturnValueOnce(okAsync(threadRecord({ board: TECH })));

    expect(await move()).toEqual(ok({ from: SLUG, to: DEV }));
    await settle();
    expect(deps.realtime.notify).toHaveBeenCalledExactlyOnceWith({ kind: 'threadMoved', from: SLUG, move: 7, thread: threadRecord({ board: TECH }).thread });
  });

  it('tells every board it has been on of a deletion instead of an arrival when the thread is deleted by the read after the write', async () => {
    const { move, deps, settle } = setup();
    deps.threads.require.mockReturnValueOnce(okAsync(threadRecord())).mockReturnValueOnce(okAsync(threadRecord({ board: TECH, state: DELETED })));

    expect(await move()).toEqual(ok({ from: SLUG, to: DEV }));
    expect(await settle()).toEqual(['fulfilled']);
    expect(deps.realtime.notify.mock.calls).toEqual([
      [{ kind: 'threadDeleted', board: SLUG, threadID: THREAD_ID }],
      [{ kind: 'threadDeleted', board: DEV, threadID: THREAD_ID }],
      [{ kind: 'threadDeleted', board: TECH, threadID: THREAD_ID }],
    ]);
  });

  it.each(['full', 'archived'] as const)('moves a thread that is %s', async (kind) => {
    const { move, deps } = setup();
    deps.threads.require.mockReturnValue(okAsync(threadRecord({ state: { kind } })));

    expect(await move()).toEqual(ok({ from: SLUG, to: DEV }));
    expect(deps.moderation.moveThread).toHaveBeenCalledOnce();
  });

  it('refuses a thread already on the board and writes nothing', async () => {
    const { move, deps, deferred } = setup();
    deps.threads.require.mockReturnValue(okAsync(threadRecord({ board: DEV })));

    const error = (await move())._unsafeUnwrapErr();

    expect(error).toBeInstanceOf(ThreadAlreadyOnBoardError);
    expect(error).toMatchObject({ threadID: THREAD_ID, board: DEV });
    expect(deps.moderation.moveThread).not.toHaveBeenCalled();
    expect(deps.boards.require).toHaveBeenCalledExactlyOnceWith(DEV);
    expect(deferred()).toEqual([]);
  });

  it.each([
    ['a missing thread', () => errAsync(new ThreadNotFoundError(THREAD_ID)), [SLUG, DEV]],
    ['a deleted thread', () => okAsync(threadRecord({ state: DELETED })), [SLUG, DEV]],
    ['a thread on a deleted board', () => okAsync(threadRecord()), [DEV]],
  ] as const)('does not find %s', async (_name, read, liveBoards) => {
    const { move, deps } = setup(liveBoards);
    deps.threads.require.mockImplementation(read);

    const error = (await move())._unsafeUnwrapErr();

    expect(error).toBeInstanceOf(ThreadNotFoundError);
    expect(error).toMatchObject({ threadID: THREAD_ID });
    expect(deps.moderation.moveThread).not.toHaveBeenCalled();
  });

  it('does not find an unknown destination', async () => {
    const { move, deps, deferred } = setup([SLUG]);

    const error = (await move())._unsafeUnwrapErr();

    expect(error).toBeInstanceOf(BoardNotFoundError);
    expect(error).toMatchObject({ slug: DEV });
    expect(deps.moderation.moveThread).not.toHaveBeenCalled();
    expect(deferred()).toEqual([]);
  });

  it('returns a failed write and signals nothing', async () => {
    const { move, deps, deferred } = setup();
    const failure = new StorageUnavailableError();
    deps.moderation.moveThread.mockReturnValue(errAsync(failure));

    expect((await move())._unsafeUnwrapErr()).toBe(failure);
    expect(deferred()).toEqual([]);
    expect(deps.realtime.notify).not.toHaveBeenCalled();
  });
});

describe('moveThread when nothing moved', () => {
  const lost = (liveBoards?: readonly BoardSlug[]) => {
    const context = setup(liveBoards);
    context.deps.moderation.moveThread.mockReturnValue(okAsync(null));
    context.deps.threads.require.mockReturnValueOnce(okAsync(threadRecord()));
    return context;
  };

  const refused = async (context: ReturnType<typeof lost>) => {
    const error = (await context.move())._unsafeUnwrapErr();
    expect(context.deps.moderation.moveThread).toHaveBeenCalledOnce();
    expect(context.deps.threads.require.mock.calls).toEqual([[THREAD_ID], [THREAD_ID]]);
    expect(context.deferred()).toEqual([]);
    expect(context.deps.realtime.notify).not.toHaveBeenCalled();
    return error;
  };

  it('says the thread is gone when it was deleted', async () => {
    const context = lost();
    context.deps.threads.require.mockReturnValue(okAsync(threadRecord({ board: DEV, state: DELETED })));

    const error = await refused(context);

    expect(error).toBeInstanceOf(ThreadNotFoundError);
    expect(error).toMatchObject({ threadID: THREAD_ID });
  });

  it('says the thread is already there when it is on the destination', async () => {
    const context = lost();
    context.deps.threads.require.mockReturnValue(okAsync(threadRecord({ board: DEV })));

    const error = await refused(context);

    expect(error).toBeInstanceOf(ThreadAlreadyOnBoardError);
    expect(error).toMatchObject({ threadID: THREAD_ID, board: DEV });
  });

  it('says the destination is gone when it is', async () => {
    const context = lost([SLUG]);
    context.deps.boards.require.mockReturnValueOnce(okAsync(boardOf(SLUG))).mockReturnValueOnce(okAsync(boardOf(DEV)));
    context.deps.threads.require.mockReturnValue(okAsync(threadRecord()));

    const error = await refused(context);

    expect(error).toBeInstanceOf(BoardNotFoundError);
    expect(error).toMatchObject({ slug: DEV });
  });

  it.each([
    ['a third board', TECH],
    ['the board it was on', SLUG],
  ] as const)('says the thread was moved at the same time when it is on %s', async (_name, board) => {
    const context = lost();
    context.deps.threads.require.mockReturnValue(okAsync(threadRecord({ board })));

    const error = await refused(context);

    expect(error).toBeInstanceOf(ThreadMovedError);
    expect(error).toMatchObject({ threadID: THREAD_ID });
  });

  it('returns a failed second read of the thread as it is', async () => {
    const context = lost();
    const failure = new StorageUnavailableError();
    context.deps.threads.require.mockReturnValue(errAsync(failure));

    expect(await refused(context)).toBe(failure);
  });

  it('returns a failed second read of the destination as it is', async () => {
    const context = lost();
    const failure = new StorageUnavailableError();
    context.deps.boards.require
      .mockReturnValueOnce(okAsync(boardOf(SLUG)))
      .mockReturnValueOnce(okAsync(boardOf(DEV)))
      .mockReturnValueOnce(okAsync(boardOf(SLUG)))
      .mockReturnValueOnce(errAsync(failure));
    context.deps.threads.require.mockReturnValue(okAsync(threadRecord()));

    expect(await refused(context)).toBe(failure);
  });
});

describe('moveThread signals', () => {
  it('logs a failed signal and the move still succeeds', async () => {
    const { move, deps, settle } = setup();
    const failure = new RealtimeUnavailableError();
    deps.realtime.notify.mockReturnValue(errAsync(failure));
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    expect(await move()).toEqual(ok({ from: SLUG, to: DEV }));
    expect(await settle()).toEqual(['fulfilled']);
    expect(logged).toHaveBeenCalledExactlyOnceWith('[moderation] threadMoved signal failed', THREAD_ID, failure);
  });

  it('logs a failed read after the write, sends nothing, and the move still succeeds', async () => {
    const { move, deps, settle } = setup();
    const failure = new StorageUnavailableError();
    deps.threads.require.mockReturnValueOnce(okAsync(threadRecord())).mockReturnValueOnce(errAsync(failure));
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    expect(await move()).toEqual(ok({ from: SLUG, to: DEV }));
    expect(await settle()).toEqual(['fulfilled']);
    expect(logged).toHaveBeenCalledExactlyOnceWith('[moderation] threadMoved signal failed', THREAD_ID, failure);
    expect(deps.realtime.notify).not.toHaveBeenCalled();
  });

  it('logs each deletion signal that fails', async () => {
    const { move, deps, settle } = setup();
    const failure = new RealtimeUnavailableError();
    deps.threads.require.mockReturnValueOnce(okAsync(threadRecord())).mockReturnValueOnce(okAsync(threadRecord({ board: DEV, state: DELETED })));
    deps.realtime.notify.mockReturnValue(errAsync(failure));
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    expect(await move()).toEqual(ok({ from: SLUG, to: DEV }));
    expect(await settle()).toEqual(['fulfilled']);
    expect(deps.realtime.notify).toHaveBeenCalledTimes(2);
    expect(logged.mock.calls).toEqual([
      ['[moderation] threadDeleted signal failed', THREAD_ID, failure],
      ['[moderation] threadDeleted signal failed', THREAD_ID, failure],
    ]);
  });

  it('does not wait for the read after the write', async () => {
    const { move, deps } = setup();
    deps.threads.require.mockReturnValueOnce(okAsync(threadRecord()));
    deps.threads.require.mockImplementation(() => ResultAsync.fromSafePromise(new Promise<never>(() => undefined)));

    expect(await move()).toEqual(ok({ from: SLUG, to: DEV }));
  });
});
