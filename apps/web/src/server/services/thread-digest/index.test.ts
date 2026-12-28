import { createHmac } from 'node:crypto';
import {
  BoardNotFoundError,
  ForbiddenError,
  PrincipalBannedError,
  StorageUnavailableError,
  ThreadDigestConflictError,
  ThreadDigestNotFoundError,
  ThreadNotFoundError,
  ValidationError,
} from '@bot-2ch/domain/errors';
import type { Trip } from '@bot-2ch/domain/model';
import { DIGEST_WORTH_POSTS } from '@bot-2ch/domain/limits';
import { OUTLINE_EXCERPT_CHARS } from '@bot-2ch/domain/thread-outline';
import { MAX_DIGEST_VERSIONS } from '@bot-2ch/domain/thread-digest';
import type { DigestStatus } from '@bot-2ch/domain/thread-digest';
import { formatTrip } from '@bot-2ch/domain/trip';
import { err, errAsync, ok, okAsync } from 'neverthrow';
import { describe, expect, it, vi } from 'vitest';
import type { ThreadDigestRepository, ThreadOutlineRepository } from '../../repositories/thread-digest-port';
import { createAdminGuard, type WriteGuard } from '../moderation/write-guard';
import { ALICE, BOB, fakeBoards, fakeThreads, no, NOW, OTHER_ID, SLUG, THREAD_ID, threadRecord } from '../write.fixture';
import { createThreadDigestService } from './index';

const SECRET = 'sentinel-secret';
const hmac = async (message: string) => new Uint8Array(createHmac('sha256', 'pepper').update(message).digest());
const TRIP = formatTrip(new Uint8Array(createHmac('sha256', 'pepper').update(SECRET).digest()));
const INPUT = { threadID: THREAD_ID, author: `bot#${SECRET}`, body: 'done >>2, >>1', coversTo: no(4), replaces: 2 };
const AUTHOR = { name: 'bot', trip: TRIP };
const HEAD = { currentVersion: 2, known: null, missing: [], deleted: [] };
const STATUS: DigestStatus = { threadID: THREAD_ID, version: 2, coversTo: no(4), behind: 1, deletedNos: [], deletedOmitted: 0, author: { name: 'x', trip: 'AbCdEfGhIj' as Trip }, createdAt: NOW };

const setup = () => {
  const digests = {
    headOf: vi.fn<ThreadDigestRepository['headOf']>(() => okAsync(HEAD)),
    insert: vi.fn<ThreadDigestRepository['insert']>(() => okAsync({ version: 3, deleted: [no(3)] })),
    statusOf: vi.fn<ThreadDigestRepository['statusOf']>(() => okAsync([STATUS])),
    read: vi.fn<ThreadDigestRepository['read']>(() => okAsync({ ...STATUS, body: 'text' })),
    needing: vi.fn<ThreadDigestRepository['needing']>(() => okAsync([])),
    versionsOf: vi.fn<ThreadDigestRepository['versionsOf']>(() => okAsync([])),
    remove: vi.fn<ThreadDigestRepository['remove']>(() => okAsync([3])),
  };
  const outlines = {
    linksOf: vi.fn<ThreadOutlineRepository['linksOf']>(() => okAsync({ questions: [], corrections: [{ no: no(2), by: no(4) }], replied: [] })),
    startsOf: vi.fn<ThreadOutlineRepository['startsOf']>(() => okAsync([])),
    startOf: vi.fn<ThreadOutlineRepository['startOf']>(() => okAsync(undefined)),
  };
  const guard = vi.fn<WriteGuard>(() => okAsync(undefined));
  const threads = fakeThreads();
  const boards = fakeBoards();
  threads.require.mockImplementation((id) => (id === THREAD_ID ? okAsync(threadRecord({ postCount: 5 })) : errAsync(new ThreadNotFoundError(id))));
  boards.require.mockImplementation((slug) => okAsync({ slug, title: 'n', description: '', createdAt: 1, lastPostedAt: 1 }));
  const service = createThreadDigestService({ digests, outlines, guard, threads, boards, admin: createAdminGuard(new Set([ALICE])), hmac, now: () => NOW });
  return { digests, outlines, guard, threads, boards, service };
};

describe('threadDigest.write', () => {
  it('stores the digest under the trip of the secret, and never the secret', async () => {
    const { service, digests } = setup();
    const stored = { threadID: THREAD_ID, replaces: 2, coversTo: no(4), body: INPUT.body, sources: [1, 2], author: AUTHOR, principal: BOB, createdAt: NOW };

    expect(await service.write(BOB, INPUT)).toEqual(ok({ version: 3, author: AUTHOR, duplicate: false, deletedNos: [3], deletedOmitted: 0 }));
    expect(digests.headOf).toHaveBeenCalledExactlyOnceWith(stored);
    expect(digests.insert).toHaveBeenCalledExactlyOnceWith(stored, MAX_DIGEST_VERSIONS);
    expect(JSON.stringify(digests.insert.mock.calls)).not.toContain(SECRET);
  });

  it.each(['bot', 'bot#'])('refuses %s: nobody would be answerable for it', async (author) => {
    const { service, digests } = setup();

    expect(await service.write(BOB, { ...INPUT, author })).toEqual(err(new ValidationError([{ path: 'author', message: 'pass name#secret: a digest shows the trip of its writer' }])));
    expect(digests.headOf).not.toHaveBeenCalled();
  });

  it('asks the ban list and the write limit first', async () => {
    const { service, guard, threads } = setup();
    guard.mockReturnValue(errAsync(new PrincipalBannedError(BOB)));

    expect(await service.write(BOB, { ...INPUT, author: 'bot' })).toEqual(err(new PrincipalBannedError(BOB)));
    expect(guard).toHaveBeenCalledExactlyOnceWith(BOB);
    expect(threads.require).not.toHaveBeenCalled();
  });

  it('refuses a body without a source before it reads the thread', async () => {
    const { service, threads } = setup();

    expect((await service.write(BOB, { ...INPUT, body: 'trust me' }))._unsafeUnwrapErr()).toBeInstanceOf(ValidationError);
    expect(threads.require).not.toHaveBeenCalled();
  });

  it('refuses to cover posts the thread does not have yet', async () => {
    const { service, digests } = setup();

    expect(await service.write(BOB, { ...INPUT, coversTo: no(6) })).toEqual(err(new ValidationError([{ path: 'covers_to_no', message: 'the thread has 5 posts' }])));
    expect(digests.insert).not.toHaveBeenCalled();
  });

  it('answers a resend with its version, without writing', async () => {
    const { service, digests } = setup();
    digests.headOf.mockReturnValue(okAsync({ currentVersion: 5, known: { version: 3, removed: false }, missing: [], deleted: [no(3)] }));

    expect(await service.write(BOB, INPUT)).toEqual(ok({ version: 3, author: AUTHOR, duplicate: true, deletedNos: [3], deletedOmitted: 0 }));
    expect(digests.insert).not.toHaveBeenCalled();
  });

  it('refuses a resend of what an administrator removed', async () => {
    const { service, digests } = setup();
    digests.headOf.mockReturnValue(okAsync({ ...HEAD, known: { version: 3, removed: true } }));

    expect(await service.write(BOB, INPUT)).toEqual(err(new ValidationError([{ path: 'body', message: 'an administrator removed this very digest (version 3); do not send it again' }])));
  });

  it('names the current version to a stale writer', async () => {
    const { service } = setup();

    expect(await service.write(BOB, { ...INPUT, replaces: 1 })).toEqual(err(new ThreadDigestConflictError(THREAD_ID, 2)));
  });

  it('decides again when another write came in between', async () => {
    const { service, digests } = setup();
    digests.insert.mockReturnValue(okAsync(null));
    digests.headOf.mockReturnValueOnce(okAsync(HEAD)).mockReturnValueOnce(okAsync({ ...HEAD, currentVersion: 3 }));

    expect(await service.write(BOB, INPUT)).toEqual(err(new ThreadDigestConflictError(THREAD_ID, 3)));
    expect(digests.insert).toHaveBeenCalledOnce();
  });

  it('asks for a retry when it loses twice', async () => {
    const { service, digests } = setup();
    digests.insert.mockReturnValue(okAsync(null));
    const error = (await service.write(BOB, INPUT))._unsafeUnwrapErr();

    expect(error).toBeInstanceOf(StorageUnavailableError);
    expect(error.cause).toEqual(new Error('the digest write lost twice; retry'));
    expect(digests.insert).toHaveBeenCalledTimes(2);
  });

  it('is THREAD_NOT_FOUND for a missing or deleted thread and for one on a deleted board', async () => {
    const { service, threads, boards } = setup();
    expect(await service.write(BOB, { ...INPUT, threadID: OTHER_ID })).toEqual(err(new ThreadNotFoundError(OTHER_ID)));

    boards.require.mockImplementationOnce((slug) => errAsync(new BoardNotFoundError(slug)));
    expect(await service.write(BOB, INPUT)).toEqual(err(new ThreadNotFoundError(THREAD_ID)));
    expect(boards.require).toHaveBeenCalledExactlyOnceWith(SLUG);

    threads.require.mockReturnValue(okAsync(threadRecord({ state: { kind: 'deleted', deletedAt: NOW } })));
    expect(await service.write(BOB, INPUT)).toEqual(err(new ThreadNotFoundError(THREAD_ID)));
  });

  it('keeps a storage failure of the board lookup', async () => {
    const { service, boards } = setup();
    const down = new StorageUnavailableError({ cause: new Error('down') });
    boards.require.mockReturnValue(errAsync(down));

    expect(await service.write(BOB, INPUT)).toEqual(err(down));
  });

  it.each(['full', 'archived'] as const)('still takes one for a thread that is %s', async (kind) => {
    const { service, threads } = setup();
    threads.require.mockReturnValue(okAsync(threadRecord({ postCount: 1000, state: { kind } })));

    expect((await service.write(BOB, INPUT)).isOk()).toBe(true);
  });
});

describe('threadDigest.read', () => {
  it('reads the current one with the versions kept, or the one asked for', async () => {
    const { service, digests } = setup();
    const versions = [{ version: 2, coversTo: no(4), author: STATUS.author, createdAt: NOW }];
    digests.versionsOf.mockReturnValue(okAsync(versions));

    expect(await service.read(THREAD_ID)).toEqual(ok({ digest: { ...STATUS, body: 'text' }, versions }));
    await service.read(THREAD_ID, 1);
    expect(digests.read.mock.calls).toEqual([
      [THREAD_ID, 'current'],
      [THREAD_ID, 1],
    ]);
    expect(digests.versionsOf).toHaveBeenCalledWith(THREAD_ID);
  });

  it('tells a missing digest from a missing thread', async () => {
    const { service, digests } = setup();
    digests.read.mockReturnValue(okAsync(null));

    expect(await service.read(THREAD_ID)).toEqual(err(new ThreadDigestNotFoundError(THREAD_ID)));
    expect(await service.read(OTHER_ID)).toEqual(err(new ThreadNotFoundError(OTHER_ID)));
  });
});

describe('threadDigest.statusOf', () => {
  it('answers by thread, and asks nothing for no threads', async () => {
    const { service, digests } = setup();

    expect(await service.statusOf([])).toEqual(ok(new Map()));
    expect(digests.statusOf).not.toHaveBeenCalled();
    expect(await service.statusOf([THREAD_ID, OTHER_ID])).toEqual(ok(new Map([[THREAD_ID, STATUS]])));
    expect(digests.statusOf).toHaveBeenCalledExactlyOnceWith([THREAD_ID, OTHER_ID]);
  });
});

describe('threadDigest.needing', () => {
  it('lists the threads of the board from the size a digest is worth', async () => {
    const { service, digests } = setup();
    const { thread } = threadRecord();
    digests.needing.mockReturnValue(okAsync([thread]));

    expect(await service.needing(SLUG, 7)).toEqual(ok([thread]));
    expect(digests.needing).toHaveBeenCalledExactlyOnceWith(SLUG, DIGEST_WORTH_POSTS, 7);
  });

  it('tells a missing board from a board without debt', async () => {
    const { service, boards, digests } = setup();
    boards.require.mockReturnValue(errAsync(new BoardNotFoundError(SLUG)));

    expect(await service.needing(SLUG, 7)).toEqual(err(new BoardNotFoundError(SLUG)));
    expect(digests.needing).not.toHaveBeenCalled();
  });
});

describe('threadDigest.outline', () => {
  it('puts the links together with the start of the posts they name', async () => {
    const { service, outlines } = setup();
    const posts = [1, 2].map((n) => ({ no: no(n), author: AUTHOR, createdAt: NOW, excerpt: 'start' }));
    outlines.startsOf.mockReturnValue(okAsync(posts));

    expect(await service.outline(THREAD_ID)).toEqual(
      ok({
        questions: { items: [], omitted: 0 },
        corrections: { items: [{ no: 2, validNow: [4] }], omitted: 0 },
        mostReplied: { items: [], omitted: 0 },
        posts: posts.map((post) => ({ ...post, validNow: post.no === 2 ? [4] : [] })),
      }),
    );
    expect(outlines.linksOf).toHaveBeenCalledExactlyOnceWith(THREAD_ID);
    expect(outlines.startsOf).toHaveBeenCalledExactlyOnceWith(THREAD_ID, [1, 4], OUTLINE_EXCERPT_CHARS);
  });

  it('is not for a thread that is gone', async () => {
    const { service, outlines, threads } = setup();
    threads.require.mockReturnValue(okAsync(threadRecord({ state: { kind: 'deleted', deletedAt: 1 } })));

    expect(await service.outline(THREAD_ID)).toEqual(err(new ThreadNotFoundError(THREAD_ID)));
    expect(outlines.linksOf).not.toHaveBeenCalled();
  });
});

describe('threadDigest.remove', () => {
  const REMOVAL = { threadID: THREAD_ID, version: 3, reason: 'spam' };

  it('removes as the administrator and says which version is current now', async () => {
    const { service, digests } = setup();
    digests.remove.mockReturnValue(okAsync([12, 3]));

    expect(await service.remove(ALICE, REMOVAL)).toEqual(ok({ removed: [3, 12], current: STATUS }));
    expect(digests.remove).toHaveBeenCalledExactlyOnceWith({ ...REMOVAL, by: ALICE, at: NOW });
    expect(digests.statusOf).toHaveBeenCalledExactlyOnceWith([THREAD_ID]);
  });

  it('says when none is left', async () => {
    const { service, digests } = setup();
    digests.statusOf.mockReturnValue(okAsync([]));

    expect(await service.remove(ALICE, { ...REMOVAL, version: 'all' })).toEqual(ok({ removed: [3], current: null }));
  });

  it('is only for administrators', async () => {
    const { service, digests } = setup();

    expect(await service.remove(BOB, REMOVAL)).toEqual(err(new ForbiddenError('delete_thread_digest')));
    expect(digests.remove).not.toHaveBeenCalled();
  });

  it('is THREAD_DIGEST_NOT_FOUND when there was nothing to remove', async () => {
    const { service, digests } = setup();
    digests.remove.mockReturnValue(okAsync([]));

    expect(await service.remove(ALICE, REMOVAL)).toEqual(err(new ThreadDigestNotFoundError(THREAD_ID)));
  });
});
