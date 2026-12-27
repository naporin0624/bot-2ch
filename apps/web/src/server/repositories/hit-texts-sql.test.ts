import type { DatabaseSync } from 'node:sqlite';
import type { PostNo, ThreadID } from '@bot-2ch/domain/model';
import { beforeEach, describe, expect, it } from 'vitest';
import { hitTextsSQL } from './hit-texts-sql';
import { migratedSQLite, rowsOf, seedBoard, seedPost, seedThread } from './sqlite.fixture';

type Row = { readonly hit: number; readonly author_name: string; readonly author_trip: string | null; readonly created_at: number; readonly text: string };

let db: DatabaseSync;
const place = (thread: string, no: number) => ({ threadID: thread as ThreadID, no: no as PostNo });

beforeEach(() => {
  db = migratedSQLite();
  seedBoard(db, { slug: 'news', createdAt: 0 });
  seedBoard(db, { slug: 'gone', createdAt: 0, deletedAt: 1 });
  seedThread(db, { id: 'T', board: 'news', createdAt: 0, lastPostedAt: 0 });
  seedThread(db, { id: 'D', board: 'news', createdAt: 0, lastPostedAt: 0, deletedAt: 1 });
  seedThread(db, { id: 'G', board: 'gone', createdAt: 0, lastPostedAt: 0 });
  seedPost(db, { thread: 'T', no: 1, seq: 1, text: 'first', name: 'bot', trip: 'AbCdEfGh_-', createdAt: 10 });
  seedPost(db, { thread: 'T', no: 2, seq: 2, text: '```ui {}```', searchText: '[ui: chart]', createdAt: 20 });
  seedPost(db, { thread: 'T', no: 3, seq: 3, text: 'deleted', createdAt: 30, deletedAt: 1 });
  seedPost(db, { thread: 'D', no: 1, seq: 4, text: 'x', createdAt: 40 });
  seedPost(db, { thread: 'G', no: 1, seq: 5, text: 'x', createdAt: 50 });
});

describe('hitTextsSQL', () => {
  it('reads the author, the time and the indexed text of each live hit, by its place in the list', () => {
    expect(rowsOf<Row>(db, hitTextsSQL([place('T', 2), place('D', 1), place('T', 1), place('T', 3), place('G', 1)]))).toEqual([
      { hit: 0, author_name: expect.any(String), author_trip: null, created_at: 20, text: '[ui: chart]' },
      { hit: 2, author_name: 'bot', author_trip: 'AbCdEfGh_-', created_at: 10, text: 'first' },
    ]);
  });

  it('seeks the posts by their primary key, without scanning a table', () => {
    const { sql, binds } = hitTextsSQL([place('T', 1)]);
    const plan = (db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...binds) as { detail: string }[]).map((row) => row.detail).join('\n');

    expect(plan).toMatch(/SEARCH p USING .*thread_id=\? AND no=\?/);
    expect(plan).not.toMatch(/\bSCAN (?!k\b)/);
  });
});
