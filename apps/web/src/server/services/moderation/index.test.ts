import { BoardNotFoundError, ForbiddenError, PostNotFoundError, RealtimeUnavailableError, StorageUnavailableError, ThreadNotFoundError, ValidationError } from '@bot-2ch/domain/errors';
import type { BoardSlug, Principal } from '@bot-2ch/domain/model';
import { err, errAsync, ok, okAsync } from 'neverthrow';
import { describe, expect, it, vi } from 'vitest';
import type { AttachmentRecord, FileStore } from '../../repositories/ports';
import type { RealtimeService } from '../types';
import { ALICE, BOB, fakeAttachments, fakeBoards, fakeModeration, fakeThreads, NOW, no, OTHER_ID, pendingAttachment, SLUG, THREAD_ID, threadRecord } from '../write.fixture';
import { createModerationService } from './index';
import { createAdminGuard } from './write-guard';

const ROOT = 'root' as Principal;

const setup = () => {
  let deferred: readonly Promise<unknown>[] = [];
  const deps = {
    attachments: fakeAttachments(),
    files: { put: vi.fn<FileStore['put']>(), get: vi.fn<FileStore['get']>(), delete: vi.fn<FileStore['delete']>(() => okAsync(undefined)) },
    moderation: fakeModeration(),
    realtime: { notify: vi.fn<RealtimeService['notify']>(() => okAsync(undefined)), connect: vi.fn<RealtimeService['connect']>() },
    boards: fakeBoards(),
    threads: fakeThreads(),
    admin: createAdminGuard(new Set([ROOT])),
    admins: new Set<string>([ROOT]),
    now: () => NOW,
    defer: (promise: Promise<unknown>) => {
      deferred = [...deferred, promise];
    },
  };
  deps.boards.require.mockImplementation((slug) => (slug === SLUG ? okAsync({ slug, title: '', description: '', createdAt: 0, lastPostedAt: 0 }) : errAsync(new BoardNotFoundError(slug))));
  return { deps, service: createModerationService(deps), settle: async () => Promise.allSettled(deferred) };
};

const attached: AttachmentRecord = { ...pendingAttachment(), lifecycle: { kind: 'attached', attachedAt: 1 } };

describe('admin guard', () => {
  it.each([
    ['deletePost', (service: ReturnType<typeof setup>['service']) => service.deletePost(ALICE, { threadID: THREAD_ID, no: no(1), reason: 'x' }), 'delete_post'],
    ['deleteThread', (service: ReturnType<typeof setup>['service']) => service.deleteThread(ALICE, { threadID: THREAD_ID, reason: 'x' }), 'delete_thread'],
    ['deleteBoard', (service: ReturnType<typeof setup>['service']) => service.deleteBoard(ALICE, { board: SLUG, reason: 'x' }), 'delete_board'],
    ['banPrincipal', (service: ReturnType<typeof setup>['service']) => service.banPrincipal(ALICE, { principal: BOB, reason: 'x' }), 'ban_principal'],
  ] as const)('%s is for admins only', async (_name, call, action) => {
    const { service, deps } = setup();

    expect(await call(service)).toEqual(err(new ForbiddenError(action)));
    expect(deps.moderation.deletePost).not.toHaveBeenCalled();
    expect(deps.moderation.ban).not.toHaveBeenCalled();
  });
});

describe('deletePost', () => {
  it('soft-deletes the post (its attachments marked in the same batch) and removes their objects after the response', async () => {
    const { service, deps, settle } = setup();
    deps.attachments.ofPost.mockReturnValue(okAsync([{ ...attached, lifecycle: { kind: 'deleted', deletedAt: NOW, object: 'requested' }, attachment: undefined }]));

    expect(await service.deletePost(ROOT, { threadID: THREAD_ID, no: no(3), reason: 'spam' })).toEqual(ok(undefined));
    await settle();
    expect(deps.moderation.deletePost).toHaveBeenCalledWith(THREAD_ID, 3, 'spam', NOW);
    expect(deps.attachments.ofPost).toHaveBeenCalledWith(THREAD_ID, 3);
    expect(deps.attachments.save).toHaveBeenCalledExactlyOnceWith(attached.id, { kind: 'deleted', deletedAt: NOW, object: 'done' }, NOW);
    expect(deps.files.delete).toHaveBeenCalledTimes(4);
  });

  it('logs a failed purge and leaves it to the Cron', async () => {
    const { service, deps, settle } = setup();
    deps.attachments.ofPost.mockReturnValue(errAsync(new StorageUnavailableError()));

    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    expect(await service.deletePost(ROOT, { threadID: THREAD_ID, no: no(3), reason: 'spam' })).toEqual(ok(undefined));
    expect((await settle()).map((outcome) => outcome.status)).toEqual(['fulfilled']);
    expect(logged).toHaveBeenCalledWith(`[moderation] purge of post ${THREAD_ID}/3 failed; the Cron retries`, expect.any(StorageUnavailableError));
    logged.mockRestore();
  });

  it('names the thread in a failed thread or board purge', async () => {
    const { service, deps, settle } = setup();
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    deps.attachments.ofThread.mockReturnValue(errAsync(new StorageUnavailableError()));
    deps.moderation.deleteBoard.mockReturnValue(okAsync([THREAD_ID]));

    await service.deleteThread(ROOT, { threadID: THREAD_ID, reason: 'x' });
    deps.threads.require.mockReturnValue(okAsync(threadRecord({ state: { kind: 'deleted', deletedAt: 1 } })));
    await service.deleteBoard(ROOT, { board: SLUG, reason: 'x' });
    await settle();

    expect(logged.mock.calls.map(([message]) => message)).toEqual([
      `[moderation] purge of thread ${THREAD_ID} failed; the Cron retries`,
      `[moderation] purge of thread ${THREAD_ID} failed; the Cron retries`,
    ]);
    logged.mockRestore();
  });

  it('reports a post that is missing or already deleted', async () => {
    const { service, deps } = setup();
    deps.moderation.deletePost.mockReturnValue(okAsync(false));

    expect(await service.deletePost(ROOT, { threadID: THREAD_ID, no: no(3), reason: 'x' })).toEqual(err(new PostNotFoundError(THREAD_ID, no(3))));
    expect(deps.attachments.ofPost).not.toHaveBeenCalled();
  });

  it('refuses a deleted or missing thread', async () => {
    const { service, deps } = setup();

    expect(await service.deletePost(ROOT, { threadID: OTHER_ID, no: no(1), reason: 'x' })).toEqual(err(new ThreadNotFoundError(OTHER_ID)));
    deps.threads.require.mockReturnValue(okAsync(threadRecord({ state: { kind: 'deleted', deletedAt: 1 } })));
    expect(await service.deletePost(ROOT, { threadID: THREAD_ID, no: no(1), reason: 'x' })).toEqual(err(new ThreadNotFoundError(THREAD_ID)));
    expect(deps.moderation.deletePost).not.toHaveBeenCalled();
  });
});

describe('deleteThread', () => {
  it('soft-deletes the thread, then signals and purges it after the response', async () => {
    const { service, deps, settle } = setup();
    deps.attachments.ofThread.mockReturnValue(okAsync([attached]));

    expect(await service.deleteThread(ROOT, { threadID: THREAD_ID, reason: 'spam' })).toEqual(ok(undefined));
    await settle();
    expect(deps.moderation.deleteThread).toHaveBeenCalledWith(THREAD_ID, 'spam', NOW);
    expect(deps.realtime.notify).toHaveBeenCalledWith({ kind: 'threadDeleted', board: SLUG, threadID: THREAD_ID });
    expect(deps.attachments.save.mock.calls[0]?.[1]).toEqual({ kind: 'deleted', deletedAt: NOW, object: 'requested' });
    expect(deps.moderation.markPurged).toHaveBeenCalledWith(THREAD_ID, NOW);
  });

  it('reports a thread deleted by someone else in between', async () => {
    const { service, deps } = setup();
    deps.moderation.deleteThread.mockReturnValue(okAsync(false));

    expect(await service.deleteThread(ROOT, { threadID: THREAD_ID, reason: 'x' })).toEqual(err(new ThreadNotFoundError(THREAD_ID)));
    expect(deps.realtime.notify).not.toHaveBeenCalled();
  });
});

describe('deleteBoard', () => {
  it('soft-deletes the board and purges each thread it took down', async () => {
    const { service, deps, settle } = setup();
    deps.moderation.deleteBoard.mockReturnValue(okAsync([THREAD_ID]));
    deps.threads.require.mockReturnValue(okAsync(threadRecord({ state: { kind: 'deleted', deletedAt: NOW } })));

    expect(await service.deleteBoard(ROOT, { board: SLUG, reason: 'closed' })).toEqual(ok(undefined));
    await settle();
    expect(deps.moderation.deleteBoard).toHaveBeenCalledWith(SLUG, 'closed', NOW);
    expect(deps.threads.require).toHaveBeenCalledWith(THREAD_ID);
    expect(deps.realtime.notify.mock.calls).toEqual([[{ kind: 'boardDeleted', board: SLUG }], [{ kind: 'threadDeleted', board: SLUG, threadID: THREAD_ID }]]);
    expect(deps.moderation.markPurged).toHaveBeenCalledWith(THREAD_ID, NOW);
  });

  it('signals the board room even when the board had no threads', async () => {
    const { service, deps, settle } = setup();
    deps.moderation.deleteBoard.mockReturnValue(okAsync([]));

    expect(await service.deleteBoard(ROOT, { board: SLUG, reason: 'closed' })).toEqual(ok(undefined));
    await settle();
    expect(deps.realtime.notify).toHaveBeenCalledExactlyOnceWith({ kind: 'boardDeleted', board: SLUG });
  });

  it('logs a failed boardDeleted signal and still answers', async () => {
    const { service, deps, settle } = setup();
    deps.moderation.deleteBoard.mockReturnValue(okAsync([]));
    deps.realtime.notify.mockReturnValue(errAsync(new RealtimeUnavailableError()));
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    expect(await service.deleteBoard(ROOT, { board: SLUG, reason: 'closed' })).toEqual(ok(undefined));
    await settle();
    expect(logged).toHaveBeenCalledWith('[moderation] boardDeleted signal failed', SLUG, expect.any(RealtimeUnavailableError));
    logged.mockRestore();
  });

  it('refuses a missing board', async () => {
    const { service, deps } = setup();

    expect(await service.deleteBoard(ROOT, { board: 'nope' as BoardSlug, reason: 'x' })).toEqual(err(new BoardNotFoundError('nope' as BoardSlug)));
    expect(deps.moderation.deleteBoard).not.toHaveBeenCalled();
  });
});

describe('isAdmin', () => {
  it.each<[string, Principal, boolean]>([
    ['a principal in ADMIN_PRINCIPALS', ROOT, true],
    ['anyone else', ALICE, false],
  ])('%s', (_name, principal, expected) => {
    expect(setup().service.isAdmin(principal)).toBe(expected);
  });
});

describe('banPrincipal', () => {
  it('bans a principal on behalf of the admin', async () => {
    const { service, deps } = setup();

    expect(await service.banPrincipal(ROOT, { principal: BOB, reason: 'spam' })).toEqual(ok(undefined));
    expect(deps.moderation.ban).toHaveBeenCalledWith(BOB, 'spam', ROOT, NOW);
  });

  it('refuses to ban an admin', async () => {
    const { service, deps } = setup();

    expect(await service.banPrincipal(ROOT, { principal: ROOT, reason: 'x' })).toEqual(err(new ValidationError([{ path: 'principal', message: 'an admin cannot be banned' }])));
    expect(deps.moderation.ban).not.toHaveBeenCalled();
  });
});
