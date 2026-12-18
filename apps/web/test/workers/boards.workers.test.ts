import { BoardNotFoundError } from '@bot-2ch/domain/errors';
import type { BoardSlug } from '@bot-2ch/domain/model';
import { err, ok } from 'neverthrow';
import { beforeEach, describe, expect, it } from 'vitest';
import { createBoardRepository } from '../../src/server/repositories/boards';
import type { BoardRepository } from '../../src/server/repositories/ports';
import { ALICE, NOW, resetDB, seedBoard } from './seed';

const slug = (value: string) => value as BoardSlug;
let boards: BoardRepository;

beforeEach(async () => {
  boards = createBoardRepository(await resetDB());
});

describe('board repository', () => {
  it('inserts a board and reads it back', async () => {
    const board = { slug: slug('news'), title: 'News', description: 'd', createdAt: NOW, lastPostedAt: NOW };

    expect(await boards.insert(board, ALICE)).toEqual(ok('inserted'));
    expect(await boards.require(slug('news'))).toEqual(ok(board));
  });

  it('reports a taken slug, deleted boards included', async () => {
    await seedBoard('gone', { deletedAt: 5 });
    const board = { slug: slug('gone'), title: 'x', description: '', createdAt: NOW, lastPostedAt: NOW };

    expect(await boards.insert(board, ALICE)).toEqual(ok('taken'));
    expect(await boards.require(slug('gone'))).toEqual(err(new BoardNotFoundError(slug('gone'))));
    expect((await boards.requireAny(slug('gone'))).map((found) => found.title)).toEqual(ok('GONE'));
  });

  it('lists live boards newest first with a keyset position', async () => {
    await seedBoard('aa', { createdAt: 3 });
    await seedBoard('bb', { createdAt: 2 });
    await seedBoard('cc', { createdAt: 2 });
    await seedBoard('dd', { createdAt: 9, deletedAt: 10 });

    const order = { sort: 'new', direction: 'desc' } as const;
    const slugs = async (after?: { at: number; id: string }) => (await boards.list({ order, ...(after === undefined ? {} : { after }), limit: 10 })).map((rows) => rows.map((row) => row.slug));

    expect(await slugs()).toEqual(ok(['aa', 'cc', 'bb']));
    expect(await slugs({ at: 2, id: 'cc' })).toEqual(ok(['bb']));
    expect(await slugs({ at: 3, id: 'aa' })).toEqual(ok(['cc', 'bb']));
    expect((await boards.list({ order, limit: 1 })).map((rows) => rows.length)).toEqual(ok(1));
  });
});
