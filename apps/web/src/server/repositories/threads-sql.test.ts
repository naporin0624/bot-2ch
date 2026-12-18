import { beforeEach, describe, expect, it } from 'vitest';
import type { DatabaseSync } from 'node:sqlite';
import type { BoardSlug } from '@bot-2ch/domain/model';
import { listThreadsSQL } from './threads-sql';
import { migratedSQLite, rowsOf, seedBoard, seedThread } from './sqlite.fixture';

let db: DatabaseSync;
const NEWS = 'news' as BoardSlug;

beforeEach(() => {
  db = migratedSQLite();
  seedBoard(db, { slug: 'news', createdAt: 0 });
  seedBoard(db, { slug: 'misc', createdAt: 0 });
  seedBoard(db, { slug: 'gone', createdAt: 0 });
  seedThread(db, { id: 'A', board: 'news', title: '猫の集会所', createdAt: 1, lastPostedAt: 30 });
  seedThread(db, { id: 'B', board: 'news', title: '犬の散歩', createdAt: 2, lastPostedAt: 10 });
  seedThread(db, { id: 'C', board: 'news', title: '猫カフェ', createdAt: 2, lastPostedAt: 20 });
  seedThread(db, { id: 'D', board: 'news', title: '猫の消えた話', createdAt: 3, lastPostedAt: 40, deletedAt: 5 });
  seedThread(db, { id: 'E', board: 'misc', title: '猫の別板', createdAt: 4, lastPostedAt: 50 });
  seedThread(db, { id: 'F', board: 'gone', title: '猫の消えた板', createdAt: 4, lastPostedAt: 50 });
  db.exec("UPDATE boards SET deleted_at = 9 WHERE slug = 'gone'");
});

const ids = (board: BoardSlug, query: Parameters<typeof listThreadsSQL>[1]) => rowsOf<{ id: string }>(db, listThreadsSQL(board, query)).map((row) => row.id);

describe('listThreadsSQL', () => {
  it.each([
    ['bump', 'desc', ['A', 'C', 'B']],
    ['bump', 'asc', ['B', 'C', 'A']],
    ['new', 'desc', ['C', 'B', 'A']],
    ['new', 'asc', ['A', 'B', 'C']],
  ] as const)('lists the live threads of the board %s %s', (sort, direction, expected) => {
    expect(ids(NEWS, { order: { sort, direction }, limit: 10 })).toEqual(expected);
  });

  it.each([
    ['new', 'desc', { at: 2, id: 'C' }, ['B', 'A']],
    ['new', 'asc', { at: 2, id: 'B' }, ['C']],
    ['bump', 'desc', { at: 20, id: 'C' }, ['B']],
    ['bump', 'asc', { at: 20, id: 'C' }, ['A']],
  ] as const)('continues %s %s strictly after %j', (sort, direction, after, expected) => {
    expect(ids(NEWS, { order: { sort, direction }, after, limit: 10 })).toEqual(expected);
  });

  it('stops at the limit and hides a deleted board', () => {
    expect(ids(NEWS, { order: { sort: 'new', direction: 'asc' }, limit: 2 })).toEqual(['A', 'B']);
    expect(ids('gone' as BoardSlug, { order: { sort: 'new', direction: 'asc' }, limit: 10 })).toEqual([]);
  });

  it.each([
    [{ kind: 'fullText', phrase: '"猫の集"' }, ['A']],
    [{ kind: 'fullText', phrase: '"の散歩"' }, ['B']],
    [{ kind: 'substring', pattern: '%猫%' }, ['A', 'C']],
    [{ kind: 'substring', pattern: '%犬%' }, ['B']],
  ] as const)('filters titles by %j', (title, expected) => {
    expect(ids(NEWS, { order: { sort: 'new', direction: 'asc' }, limit: 10, title })).toEqual(expected);
  });
});

it('matches titles, never the thread ids the index also holds', () => {
  seedThread(db, { id: 'XYZ99', board: 'news', title: '鳥', createdAt: 5, lastPostedAt: 5 });

  expect(ids(NEWS, { order: { sort: 'new', direction: 'asc' }, limit: 10, title: { kind: 'fullText', phrase: '"XYZ"' } })).toEqual([]);
  expect(ids(NEWS, { order: { sort: 'new', direction: 'asc' }, limit: 10, title: { kind: 'substring', pattern: '%鳥%' } })).toEqual(['XYZ99']);
});
