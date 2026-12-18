import { beforeEach, describe, expect, it } from 'vitest';
import type { DatabaseSync } from 'node:sqlite';
import { listBoardsSQL } from './boards-sql';
import { migratedSQLite, rowsOf, seedBoard, seedThread } from './sqlite.fixture';

let db: DatabaseSync;

beforeEach(() => {
  db = migratedSQLite();
  seedBoard(db, { slug: 'aa', createdAt: 1 });
  seedBoard(db, { slug: 'bb', createdAt: 2 });
  seedBoard(db, { slug: 'cc', createdAt: 2 });
  seedBoard(db, { slug: 'dd', createdAt: 9, deletedAt: 10 });
  // Activity comes from the threads (0005 triggers): aa 30, bb 10 (its creation), cc 20.
  seedThread(db, { id: 't1', board: 'aa', createdAt: 1, lastPostedAt: 30 });
  seedThread(db, { id: 't2', board: 'cc', createdAt: 2, lastPostedAt: 20 });
  seedThread(db, { id: 't3', board: 'bb', createdAt: 2, lastPostedAt: 10 });
});

const slugs = (query: Parameters<typeof listBoardsSQL>[0]) => rowsOf<{ slug: string }>(db, listBoardsSQL(query)).map((row) => row.slug);

describe('listBoardsSQL', () => {
  it.each([
    ['new', 'desc', ['cc', 'bb', 'aa']],
    ['new', 'asc', ['aa', 'bb', 'cc']],
    ['bump', 'desc', ['aa', 'cc', 'bb']],
    ['bump', 'asc', ['bb', 'cc', 'aa']],
  ] as const)('lists live boards %s %s', (sort, direction, expected) => {
    expect(slugs({ order: { sort, direction }, limit: 10 })).toEqual(expected);
  });

  it.each([
    ['new', 'desc', { at: 2, id: 'cc' }, ['bb', 'aa']],
    ['new', 'asc', { at: 2, id: 'bb' }, ['cc']],
    ['bump', 'desc', { at: 20, id: 'cc' }, ['bb']],
    ['bump', 'asc', { at: 20, id: 'cc' }, ['aa']],
  ] as const)('continues %s %s strictly after %j', (sort, direction, after, expected) => {
    expect(slugs({ order: { sort, direction }, after, limit: 10 })).toEqual(expected);
  });

  it('stops at the limit and returns the columns the board needs', () => {
    expect(rowsOf(db, listBoardsSQL({ order: { sort: 'new', direction: 'asc' }, limit: 1 }))).toEqual([{ slug: 'aa', title: 'aa', description: '', createdAt: 1, lastPostedAt: 30 }]);
  });
});
