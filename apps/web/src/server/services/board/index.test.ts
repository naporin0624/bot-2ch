import { BoardExistsError, BoardNotFoundError, PrincipalBannedError, StorageUnavailableError, ValidationError } from '@bot-2ch/domain/errors';
import { encodePageCursor } from '@bot-2ch/domain/cursor';
import type { Board, BoardSlug, PageCursor, Principal } from '@bot-2ch/domain/model';
import { err, errAsync, ok, okAsync } from 'neverthrow';
import { describe, expect, it, vi } from 'vitest';
import type { BoardRepository } from '../../repositories/ports';
import type { WriteGuard } from '../moderation/write-guard';
import { BOARDS_PAGE } from '@bot-2ch/domain/read-params';
import type { PageOrder } from '@bot-2ch/domain/cursor';
import { createBoardService } from './index';

const NOW = 1_700_000_000_000;
const alice = 'alice' as Principal;
const board = (slug: string, createdAt = NOW, lastPostedAt = createdAt + 7): Board => ({ slug: slug as BoardSlug, title: slug, description: '', createdAt, lastPostedAt });
const NEW_DESC: PageOrder = { sort: 'new', direction: 'desc' };
const defaults = { sort: 'new', direction: 'desc' } as const;

const repository = (overrides: Partial<BoardRepository> = {}): BoardRepository => ({
  list: () => okAsync([]),
  require: (slug) => errAsync(new BoardNotFoundError(slug)),
  insert: () => okAsync('inserted'),
  requireAny: (slug) => errAsync(new BoardNotFoundError(slug)),
  ...overrides,
});

const service = (repo: BoardRepository, guard: WriteGuard = () => okAsync(undefined)) => createBoardService({ boards: repo, guard, now: () => NOW });

describe('board.list', () => {
  it('reads one more than the default page to know whether another page follows', async () => {
    const list = vi.fn<BoardRepository['list']>(() => okAsync([board('aa')]));

    expect(await service(repository({ list })).list(defaults)).toEqual(ok({ items: [board('aa')], nextCursor: null }));
    expect(list).toHaveBeenCalledWith({ order: NEW_DESC, limit: BOARDS_PAGE.default + 1 });
  });

  it('passes the order and the requested limit', async () => {
    const list = vi.fn<BoardRepository['list']>(() => okAsync([]));

    await service(repository({ list })).list({ sort: 'bump', direction: 'asc', limit: 3 });

    expect(list).toHaveBeenCalledWith({ order: { sort: 'bump', direction: 'asc' }, limit: 4 });
  });

  it.each<{ sort: 'new' | 'bump'; at: number }>([
    { sort: 'new', at: NOW - 2 },
    { sort: 'bump', at: NOW - 2 + 7 },
  ])('gives a $sort cursor at the last board of a full page', async ({ sort, at }) => {
    const rows = [board('b0', NOW), board('b1', NOW - 1), board('b2', NOW - 2), board('b3', NOW - 3)];
    const page = await service(repository({ list: () => okAsync(rows) })).list({ sort, direction: 'desc', limit: 3 });

    expect(page.map((value) => value.items)).toEqual(ok(rows.slice(0, 3)));
    expect(page.map((value) => value.nextCursor)).toEqual(ok(encodePageCursor({ sort, direction: 'desc' }, { at, id: 'b2' })));
  });

  it('decodes the cursor into the keyset position', async () => {
    const list = vi.fn<BoardRepository['list']>(() => okAsync([]));

    await service(repository({ list })).list({ ...defaults, cursor: encodePageCursor(NEW_DESC, { at: 5, id: 'zz' }) });

    expect(list).toHaveBeenCalledWith({ order: NEW_DESC, after: { at: 5, id: 'zz' }, limit: BOARDS_PAGE.default + 1 });
  });

  it.each(['nope', encodePageCursor({ sort: 'new', direction: 'asc' }, { at: 5, id: 'zz' })])('rejects the cursor %j', async (cursor) => {
    expect(await service(repository()).list({ ...defaults, cursor: cursor as PageCursor })).toEqual(err(new ValidationError([{ path: 'cursor', message: 'invalid cursor' }])));
  });
});

describe('board.get', () => {
  it('reads a live board', async () => {
    expect(await service(repository({ require: () => okAsync(board('aa')) })).get('aa' as BoardSlug)).toEqual(ok(board('aa')));
  });
});

describe('board.create', () => {
  const input = { slug: 'news' as BoardSlug, title: 'News', description: 'd' };

  it('inserts a board stamped now, attributed to the principal', async () => {
    const insert = vi.fn<BoardRepository['insert']>(() => okAsync('inserted'));

    expect(await service(repository({ insert })).create(alice, input)).toEqual(ok({ kind: 'created', value: { slug: 'news', title: 'News', description: 'd', createdAt: NOW, lastPostedAt: NOW } }));
    expect(insert).toHaveBeenCalledWith({ slug: 'news', title: 'News', description: 'd', createdAt: NOW, lastPostedAt: NOW }, alice);
  });

  it('answers BOARD_EXISTS with the board that holds the slug', async () => {
    const existing = board('news', 1);
    const result = await service(repository({ insert: () => okAsync('taken'), require: () => okAsync(existing), requireAny: () => okAsync(existing) })).create(alice, input);

    expect(result).toEqual(err(new BoardExistsError(existing)));
  });

  it('answers BOARD_EXISTS for a deleted board with the slug only, never its moderated title or description', async () => {
    const deleted = { ...board('news', 1), title: '消された題', description: '消された説明' };
    const result = await service(repository({ insert: () => okAsync('taken'), requireAny: () => okAsync(deleted) })).create(alice, input);

    expect(result).toEqual(err(new BoardExistsError({ slug: deleted.slug, title: '', description: '', createdAt: deleted.createdAt, lastPostedAt: deleted.lastPostedAt })));
  });

  it('passes a failed read of the live board through unchanged', async () => {
    const outage = new StorageUnavailableError();
    const result = await service(repository({ insert: () => okAsync('taken'), require: () => errAsync(outage), requireAny: () => okAsync(board('news')) })).create(alice, input);

    expect(result._unsafeUnwrapErr()).toBe(outage);
  });

  it('reports a slug that vanished between the insert and the read as unavailable (retryable)', async () => {
    const result = await service(repository({ insert: () => okAsync('taken') })).create(alice, input);

    expect(result._unsafeUnwrapErr()).toBeInstanceOf(StorageUnavailableError);
    expect(result._unsafeUnwrapErr().cause).toEqual(new BoardNotFoundError(input.slug));
  });

  it('passes a failed read of the existing board through unchanged', async () => {
    const outage = new StorageUnavailableError();
    const result = await service(repository({ insert: () => okAsync('taken'), requireAny: () => errAsync(outage) })).create(alice, input);

    expect(result._unsafeUnwrapErr()).toBe(outage);
  });

  it('stops at the write guard', async () => {
    const insert = vi.fn<BoardRepository['insert']>(() => okAsync('inserted'));
    const banned = new PrincipalBannedError(alice);

    expect(await service(repository({ insert }), () => errAsync(banned)).create(alice, input)).toEqual(err(banned));
    expect(insert).not.toHaveBeenCalled();
  });
});
