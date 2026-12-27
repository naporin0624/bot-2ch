import type { DatabaseSync } from 'node:sqlite';
import type { PostNo, ThreadID } from '@bot-2ch/domain/model';
import type { PostKey } from '@bot-2ch/domain/question';
import { MAX_READ_BRANCHES } from '@bot-2ch/domain/thread-branch';
import { beforeEach, describe, expect, it } from 'vitest';
import { migratedSQLite, rowsOf, seedBoard, seedPost, seedThread } from './sqlite.fixture';
import { branchedFromSQL, branchesSQL, insertBranchSQL } from './thread-branches-sql';

const key = (thread: string, no: number): PostKey => ({ threadID: thread as ThreadID, no: no as PostNo });
const SOURCE = key('T1', 2);

let db: DatabaseSync;

/** As in the batch: insertBranchSQL follows a statement that wrote one row. */
const branch = (thread: string, source: PostKey, written = true): void => {
  db.exec(`UPDATE posts SET no = no WHERE seq = ${written ? 1 : -1}`);
  const { sql, binds } = insertBranchSQL(thread as ThreadID, source);
  db.prepare(sql).run(...binds);
};
const links = () =>
  db
    .prepare('SELECT * FROM thread_branches ORDER BY thread_id')
    .all()
    .map((row) => Object.values(row));
const originOf = (thread: string): unknown => {
  const row = db.prepare(`SELECT ${branchedFromSQL('threads.id')} AS origin FROM threads WHERE id = ?`).get(thread);
  return row?.['origin'] === null ? null : JSON.parse(String(row?.['origin']));
};
const branchesOf = ({ threadID }: PostKey, ...nos: readonly number[]) =>
  rowsOf<{ no: number; branches: string }>(db, branchesSQL(threadID, nos as readonly PostNo[])).map((row) => [row.no, JSON.parse(row.branches)]);
/** The threads of one post, whose order the statement leaves to the domain. */
const leftOf = (post: PostKey): readonly [string, string, string][] => {
  const [row] = rowsOf<{ branches: string }>(db, branchesSQL(post.threadID, [post.no]));
  const left: [string, string, string][] = JSON.parse(row?.branches ?? '[]');
  return left.toSorted(([a], [b]) => a.localeCompare(b));
};
const remove = (table: 'posts' | 'threads' | 'boards', where: string) => db.exec(`UPDATE ${table} SET deleted_at = 1 WHERE ${where}`);
const planOf = (sql: string, binds: readonly (string | number | null)[]) => (db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...binds) as { detail: string }[]).map((row) => row.detail).join('\n');

beforeEach(() => {
  db = migratedSQLite();
  seedBoard(db, { slug: 'b1', createdAt: 0 });
  seedBoard(db, { slug: 'b2', createdAt: 0 });
  seedThread(db, { id: 'T1', board: 'b1', title: 'one', createdAt: 0, lastPostedAt: 0 });
  seedThread(db, { id: 'T2', board: 'b2', title: 'two', createdAt: 0, lastPostedAt: 0 });
  seedThread(db, { id: 'T3', board: 'b1', title: 'three', createdAt: 0, lastPostedAt: 0 });
  seedPost(db, { thread: 'T1', no: 1, seq: 1, text: 'x' });
  seedPost(db, { thread: 'T1', no: 2, seq: 2, text: 'y' });
});

describe('insertBranchSQL', () => {
  it('writes one link after the post it follows, and none when that wrote nothing', () => {
    branch('T3', SOURCE, false);
    expect(links()).toEqual([]);
    branch('T2', SOURCE);
    expect(links()).toEqual([['T2', 'T1', 2]]);
  });

  it('lets a thread leave a post of a full or an archived thread', () => {
    db.exec("UPDATE threads SET post_count = 1000, is_archived = 1 WHERE id = 'T1'");
    branch('T2', SOURCE);
    expect(links()).toHaveLength(1);
  });

  it.each([
    ['a post that does not exist', key('T1', 9), undefined],
    ['a thread that does not exist', key('T9', 1), undefined],
    ['a deleted post', SOURCE, ['posts', 'no = 2']],
    ['a post of a deleted thread', SOURCE, ['threads', "id = 'T1'"]],
    ['a post of a deleted board', SOURCE, ['boards', "slug = 'b1'"]],
  ] as const)('fails on %s, which rolls the batch back', (_name, source, removed) => {
    if (removed !== undefined) remove(removed[0], removed[1]);
    expect(() => branch('T2', source)).toThrow('constraint failed: thread_branches.source_no');
    expect(links()).toEqual([]);
  });
});

describe('branchedFromSQL', () => {
  it('names the post with the board and the title of its thread as they are now', () => {
    branch('T2', SOURCE);
    db.exec("UPDATE threads SET board_slug = 'b2' WHERE id = 'T1'");
    expect([originOf('T2'), originOf('T3')]).toEqual([['T1', 2, 'b2', 'one'], null]);
  });

  it.each([
    ['post', 'posts', 'no = 2'],
    ['thread', 'threads', "id = 'T1'"],
    ['board', 'boards', "slug = 'b1'"],
  ] as const)('is empty once the %s of the source is deleted', (_name, table, where) => {
    branch('T2', SOURCE);
    remove(table, where);
    expect(originOf('T2')).toBeNull();
  });
});

describe('branchesSQL', () => {
  it('lists for each post the threads that left it, on the board where they are now', () => {
    branch('T2', SOURCE);
    branch('T3', SOURCE);
    db.exec("UPDATE threads SET board_slug = 'b2' WHERE id = 'T3'");
    expect(branchesOf(SOURCE, 1, 2).map(([no]) => no)).toEqual([1, 2]);
    expect(leftOf(key('T1', 1))).toEqual([]);
    expect(leftOf(SOURCE)).toEqual([
      ['T2', 'b2', 'two'],
      ['T3', 'b2', 'three'],
    ]);
  });

  it.each([
    ['thread', 'threads', "id = 'T2'"],
    ['board', 'boards', "slug = 'b2'"],
  ] as const)('leaves out a thread whose %s was deleted', (_name, table, where) => {
    branch('T2', SOURCE);
    branch('T3', SOURCE);
    remove(table, where);
    expect(leftOf(SOURCE)).toEqual([['T3', 'b1', 'three']]);
  });

  it('looks only at the newest links of a post', () => {
    const ids = Array.from({ length: MAX_READ_BRANCHES + 1 }, (_, index) => `U${String(index).padStart(3, '0')}`);
    for (const id of ids) {
      seedThread(db, { id, board: 'b1', title: id, createdAt: 0, lastPostedAt: 0 });
      branch(id, SOURCE);
    }
    expect(leftOf(SOURCE).map(([id]) => id)).toEqual(ids.slice(1));
  });

  it('has no row at all for a thread that no thread left, whatever left others', () => {
    branch('T2', SOURCE);
    expect(branchesOf(key('T2', 1), 1, 2)).toEqual([]);
  });

  it('looks everything up on an index', () => {
    const { sql, binds } = branchesSQL(SOURCE.threadID, [SOURCE.no]);
    expect(planOf(sql, binds)).toMatch(/SEARCH l USING COVERING INDEX thread_branches_source_idx/);
    expect(planOf(sql, binds)).toMatch(/SEARCH thread_branches USING COVERING INDEX thread_branches_source_idx/);
    expect(planOf(sql, binds)).not.toMatch(/\bSCAN (?!k\b|l\b)|TEMP B-TREE/);
  });
});
