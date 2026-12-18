import { BoardExistsError, BoardNotFoundError, PrincipalBannedError, StorageUnavailableError, ValidationError } from '@bot-2ch/domain/errors';
import { encodePageCursor } from '@bot-2ch/domain/cursor';
import type { Board, BoardSlug, PageCursor, Principal } from '@bot-2ch/domain/model';
import { err, errAsync, ok, okAsync } from 'neverthrow';
import { describe, expect, it, vi } from 'vitest';
import type { BoardRepository } from '../../repositories/ports';
import type { WriteGuard } from '../moderation/write-guard';
import { BOARD_PAGE_SIZE, createBoardService } from './index';

const NOW = 1_700_000_000_000;
const alice = 'alice' as Principal;
const board = (slug: string, createdAt = NOW): Board => ({ slug: slug as BoardSlug, title: slug, description: '', createdAt });

const repository = (overrides: Partial<BoardRepository> = {}): BoardRepository => ({
  list: () => okAsync([]),
  require: (slug) => errAsync(new BoardNotFoundError(slug)),
  insert: () => okAsync('inserted'),
  requireAny: (slug) => errAsync(new BoardNotFoundError(slug)),
  ...overrides,
});

const service = (repo: BoardRepository, guard: WriteGuard = () => okAsync(undefined)) => createBoardService({ boards: repo, guard, now: () => NOW });

describe('board.list', () => {
  it('reads one more than a page to know whether another page follows', async () => {
    const list = vi.fn<BoardRepository['list']>(() => okAsync([board('aa')]));

    expect(await service(repository({ list })).list({})).toEqual(ok({ items: [board('aa')], nextCursor: null }));
    expect(list).toHaveBeenCalledWith(undefined, BOARD_PAGE_SIZE + 1);
  });

  it('gives a cursor at the last board of a full page', async () => {
    const rows = Array.from({ length: BOARD_PAGE_SIZE + 1 }, (_, index) => board(`b${index}`, NOW - index));
    const page = await service(repository({ list: () => okAsync(rows) })).list({});

    expect(page.map((value) => value.items.length)).toEqual(ok(BOARD_PAGE_SIZE));
    expect(page.map((value) => value.nextCursor)).toEqual(ok(encodePageCursor({ at: NOW - (BOARD_PAGE_SIZE - 1), id: `b${BOARD_PAGE_SIZE - 1}` })));
  });

  it('decodes the cursor into the keyset position', async () => {
    const list = vi.fn<BoardRepository['list']>(() => okAsync([]));

    await service(repository({ list })).list({ cursor: encodePageCursor({ at: 5, id: 'zz' }) });

    expect(list).toHaveBeenCalledWith({ at: 5, id: 'zz' }, BOARD_PAGE_SIZE + 1);
  });

  it('rejects a malformed cursor', async () => {
    expect(await service(repository()).list({ cursor: 'nope' as PageCursor })).toEqual(err(new ValidationError([{ path: 'cursor', message: 'invalid cursor' }])));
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

    expect(await service(repository({ insert })).create(alice, input)).toEqual(ok({ kind: 'created', value: { slug: 'news', title: 'News', description: 'd', createdAt: NOW } }));
    expect(insert).toHaveBeenCalledWith({ slug: 'news', title: 'News', description: 'd', createdAt: NOW }, alice);
  });

  it('answers BOARD_EXISTS with the board that holds the slug', async () => {
    const existing = board('news', 1);
    const result = await service(repository({ insert: () => okAsync('taken'), require: () => okAsync(existing), requireAny: () => okAsync(existing) })).create(alice, input);

    expect(result).toEqual(err(new BoardExistsError(existing)));
  });

  it('answers BOARD_EXISTS for a deleted board with the slug only, never its moderated title or description', async () => {
    const deleted = { ...board('news', 1), title: '消された題', description: '消された説明' };
    const result = await service(repository({ insert: () => okAsync('taken'), requireAny: () => okAsync(deleted) })).create(alice, input);

    expect(result).toEqual(err(new BoardExistsError({ slug: deleted.slug, title: '', description: '', createdAt: deleted.createdAt })));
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
