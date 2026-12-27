import type { DatabaseSync } from 'node:sqlite';
import type { PostNo, ThreadID } from '@bot-2ch/domain/model';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Fragment } from './sql';
import { migratedSQLite, rowsOf, seedBoard, seedPost, seedThread } from './sqlite.fixture';
import { postStartsSQL, threadCorrectionsSQL, threadRepliedSQL } from './thread-outline-sql';

const A = 'A' as ThreadID;
let db: DatabaseSync;

const rows = (query: Fragment) => rowsOf<object>(db, query).map((row) => ({ ...row }));
const correct = (thread: string, to: number, from: number) => db.prepare('INSERT INTO post_corrections (thread_id, to_no, from_no) VALUES (?, ?, ?)').run(thread, to, from);
const reply = (thread: string, from: number, to: number) => db.prepare('INSERT INTO post_replies (thread_id, from_no, to_no) VALUES (?, ?, ?)').run(thread, from, to);
const deletePost = (no: number) => db.prepare("UPDATE posts SET deleted_at = 1 WHERE thread_id = 'A' AND no = ?").run(no);

beforeEach(() => {
  db = migratedSQLite();
  seedBoard(db, { slug: 'news', createdAt: 0 });
  for (const [offset, thread] of ['A', 'B'].entries()) {
    seedThread(db, { id: thread, board: 'news', createdAt: 0, lastPostedAt: 0 });
    // 1 and 3 are by one trip, 2 by another, 4 and 5 by nobody.
    for (const [index, trip] of ['mine', 'yours', 'mine', undefined, undefined].entries())
      seedPost(db, { thread, no: index + 1, seq: offset * 10 + index + 1, text: `text ${index + 1}`, ...(trip === undefined ? {} : { trip }) });
  }
});

describe('threadCorrectionsSQL', () => {
  it('lists the corrections between live posts of the thread', () => {
    for (const [to, from] of [[2, 4], [1, 5], [1, 3]] as const) correct('A', to, from); // prettier-ignore
    correct('B', 1, 2);
    expect(rows(threadCorrectionsSQL(A))).toEqual([{ to_no: 1, from_no: 3 }, { to_no: 1, from_no: 5 }, { to_no: 2, from_no: 4 }]); // prettier-ignore

    deletePost(5);
    deletePost(2);
    expect(rows(threadCorrectionsSQL(A))).toEqual([{ to_no: 1, from_no: 3 }]);
  });
});

describe('threadRepliedSQL', () => {
  it('counts the replies of others per post, those without a trip too', () => {
    for (const [from, to] of [[2, 1], [3, 1], [4, 1], [5, 4], [5, 2]] as const) reply('A', from, to); // prettier-ignore
    reply('B', 2, 1);

    expect(rows(threadRepliedSQL(A))).toEqual([{ to_no: 1, replies: 2 }, { to_no: 2, replies: 1 }, { to_no: 4, replies: 1 }]); // prettier-ignore
  });

  it('counts neither from nor to a deleted post', () => {
    for (const [from, to] of [[2, 1], [4, 1], [5, 2]] as const) reply('A', from, to); // prettier-ignore
    deletePost(2);

    expect(rows(threadRepliedSQL(A))).toEqual([{ to_no: 1, replies: 1 }]);
  });
});

describe('postStartsSQL', () => {
  it('answers the start of the live posts asked for, in the order of the thread', () => {
    deletePost(4);

    expect(rows(postStartsSQL(A, [5, 4, 1, 9] as PostNo[], 3))).toEqual([
      { no: 1, author_name: 'a', author_trip: 'mine', created_at: 100, excerpt: 'tex' },
      { no: 5, author_name: 'a', author_trip: null, created_at: 100, excerpt: 'tex' },
    ]);
  });
});

it('walks no table but the links of the thread', () => {
  const plans = [threadCorrectionsSQL(A), threadRepliedSQL(A), postStartsSQL(A, [1 as PostNo], 3)].flatMap(({ sql, binds }) =>
    rowsOf<{ detail: string }>(db, { sql: `EXPLAIN QUERY PLAN ${sql}`, binds }).map((row) => row.detail),
  );

  expect(plans.filter((detail) => /^SCAN (l|p|target|source)\b/.test(detail))).toEqual([]);
});
