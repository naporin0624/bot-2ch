import type { DatabaseSync } from 'node:sqlite';
import { beforeEach, describe, expect, it } from 'vitest';
import { migratedSQLite, seedBoard, seedPost, seedThread } from '../../apps/web/src/server/repositories/sqlite.fixture';
import { countOf, postsOf, sampleLinesOf, threadsOf } from './thread-drift';
import { POST_COUNT, POSTS, SAMPLED, THREADS } from './thread-drift-sql';

const OLD = '01KD0000000000000000000001';
const NEW = '01KD0000000000000000000002';
const OTHER = '01KD0000000000000000000003';
const UNTIL = 1000;

let db: DatabaseSync;

/** Every value as text, as scripts/thread-drift.ts sends it, and the rows in the envelope D1 answers with. */
const answer = (sql: string, ...params: readonly unknown[]): unknown => [{ results: db.prepare(sql).all(...params.map(String)) }];

const list = (...values: readonly unknown[]): string => JSON.stringify(values);

const reply = (thread: string, from: number, to: number): void => {
  db.prepare('INSERT INTO post_replies (thread_id, from_no, to_no) VALUES (?, ?, ?)').run(thread, from, to);
};

beforeEach(() => {
  db = migratedSQLite();
  seedBoard(db, { slug: 'aa', createdAt: 1 });
  seedBoard(db, { slug: 'bb', createdAt: 1 });
  seedThread(db, { id: OLD, board: 'aa', title: 'the old one', createdAt: 100, lastPostedAt: 100 });
  seedThread(db, { id: NEW, board: 'aa', createdAt: 200, lastPostedAt: 200 });
  seedThread(db, { id: OTHER, board: 'bb', createdAt: 300, lastPostedAt: 300 });
});

describe('THREADS', () => {
  const threads = ({ until = UNTIL, thread = list(), board = list(), without = list() } = {}) => threadsOf(answer(THREADS, until, thread, board, without));
  const ids = (options?: Parameters<typeof threads>[0]) => threads(options)?.map(({ id }) => id);
  const isFromAnother = (id: string) => threads()?.find((thread) => thread.id === id)?.isFromAnother;

  it('reads the threads that started before the end', () => {
    expect(threads({ until: 300 })).toEqual([
      { id: OLD, createdAt: 100, maxChars: undefined, isFromAnother: false },
      { id: NEW, createdAt: 200, maxChars: undefined, isFromAnother: false },
    ]);
  });

  it('reads the rules of a thread', () => {
    db.prepare('UPDATE threads SET rules = ? WHERE id = ?').run(JSON.stringify([{ type: 'length', props: { max: 250 } }]), OLD);
    expect(threads({ thread: list(OLD) })?.[0]?.maxChars).toBe(250);
  });

  it('leaves out a deleted thread and the threads of a deleted board', () => {
    db.prepare('UPDATE threads SET deleted_at = 5 WHERE id = ?').run(OLD);
    db.prepare("UPDATE boards SET deleted_at = 5 WHERE slug = 'bb'").run();
    expect(ids()).toEqual([NEW]);
  });

  it('takes the threads and boards asked for, and leaves out others', () => {
    expect(ids({ thread: list(OLD, OTHER) })).toEqual([OLD, OTHER]);
    expect(ids({ board: list('bb') })).toEqual([OTHER]);
    expect(ids({ without: list('aa') })).toEqual([OTHER]);
    expect(ids({ thread: list(OLD, OTHER), without: list('bb') })).toEqual([OLD]);
  });

  it('finds an older thread named in post 1', () => {
    seedPost(db, { thread: NEW, no: 1, seq: 1, text: `from /aa/${OLD}` });
    expect(isFromAnother(NEW)).toBe(true);
  });

  it('does not count a later thread, the thread itself, another post or a deleted post 1', () => {
    seedPost(db, { thread: OLD, no: 1, seq: 1, text: `${OLD} ${NEW}` });
    seedPost(db, { thread: NEW, no: 1, seq: 2, text: 'x' });
    seedPost(db, { thread: NEW, no: 2, seq: 3, text: OLD });
    seedPost(db, { thread: OTHER, no: 1, seq: 4, text: OLD, deletedAt: 5 });
    expect(threads()?.map((thread) => thread.isFromAnother)).toEqual([false, false, false]);
  });

  it('does not know it for a post 1 in R2 whose start names no thread', () => {
    seedPost(db, { thread: NEW, no: 1, seq: 1, text: 'the start', body: null });
    expect([isFromAnother(NEW), isFromAnother(OTHER)]).toEqual([undefined, false]);
  });

  it('finds the name at the start of a post 1 in R2, or in its search text', () => {
    seedPost(db, { thread: NEW, no: 1, seq: 1, text: OLD, body: null });
    seedPost(db, { thread: OTHER, no: 1, seq: 2, text: 'the start', body: null, searchText: `longer ${OLD}` });
    expect([isFromAnother(NEW), isFromAnother(OTHER)]).toEqual([true, true]);
  });

  it('knows it when a deleted post 1 or a later post is in R2', () => {
    seedPost(db, { thread: NEW, no: 1, seq: 1, text: 'x', body: null, deletedAt: 5 });
    seedPost(db, { thread: OTHER, no: 1, seq: 2, text: 'x' });
    seedPost(db, { thread: OTHER, no: 2, seq: 3, text: 'x', body: null });
    expect([isFromAnother(NEW), isFromAnother(OTHER)]).toEqual([false, false]);
  });
});

describe.each([
  ['POST_COUNT', () => countOf(answer(POST_COUNT, UNTIL, list(OLD, NEW)))],
  ['POSTS', () => postsOf(answer(POSTS, UNTIL, list(OLD, NEW), 0, 10))?.length],
])('%s', (_, count) => {
  it('takes the live posts of the threads, before the end', () => {
    seedPost(db, { thread: OLD, no: 1, seq: 1, text: 'x', createdAt: UNTIL - 1 });
    seedPost(db, { thread: OLD, no: 2, seq: 2, text: 'x', createdAt: UNTIL });
    seedPost(db, { thread: OLD, no: 3, seq: 3, text: 'x', deletedAt: 5 });
    seedPost(db, { thread: NEW, no: 1, seq: 4, text: 'x' });
    seedPost(db, { thread: OTHER, no: 1, seq: 5, text: 'x' });
    expect(count()).toBe(2);
  });
});

describe('POSTS', () => {
  it('reads each post with what it answers', () => {
    seedPost(db, { thread: OLD, no: 1, seq: 1, text: 'four', textChars: 3, createdAt: 100 });
    seedPost(db, { thread: OLD, no: 2, seq: 2, text: 'x', createdAt: 101 });
    seedPost(db, { thread: OLD, no: 3, seq: 3, text: 'xy', createdAt: 102 });
    seedPost(db, { thread: NEW, no: 3, seq: 4, text: 'x', createdAt: 103 });
    reply(OLD, 3, 1);
    reply(OLD, 3, 2);
    expect(postsOf(answer(POSTS, UNTIL, list(OLD, NEW), 0, 10))).toEqual([
      { threadID: OLD, no: 1, seq: 1, createdAt: 100, chars: 4, author: 1, replyTo: [] },
      { threadID: OLD, no: 2, seq: 2, createdAt: 101, chars: 1, author: 1, replyTo: [] },
      { threadID: OLD, no: 3, seq: 3, createdAt: 102, chars: 2, author: 1, replyTo: [1, 2] },
      { threadID: NEW, no: 3, seq: 4, createdAt: 103, chars: 1, author: 1, replyTo: [] },
    ]);
  });

  it('tells authors by trip, or by name without one, the same on every page', () => {
    const authors = [{ name: 'a', trip: 'T' }, { name: 'b', trip: 'T' }, { name: 'a' }, { name: 'a' }, { name: 'T' }];
    authors.forEach((author, index) => seedPost(db, { thread: OLD, no: index + 1, seq: index + 1, text: 'x', ...author }));
    const page = (after: number, size: number) => postsOf(answer(POSTS, UNTIL, list(OLD), after, size))?.map(({ seq, author }) => [seq, author]);
    const all = page(0, 10) ?? [];
    const ranks = all.map(([, author]) => author);
    expect([ranks[0] === ranks[1], ranks[2] === ranks[3], new Set(ranks).size]).toEqual([true, true, 3]);
    expect(page(0, 2)).toEqual(all.slice(0, 2));
    expect(page(2, 2)).toEqual(all.slice(2, 4));
    expect(page(4, 2)).toEqual(all.slice(4));
  });
});

describe('SAMPLED', () => {
  const sampled = (...picked: readonly (readonly [string, number])[]) => sampleLinesOf(answer(SAMPLED, JSON.stringify(picked)))?.map((line): unknown => JSON.parse(line));

  it('reads the picked posts with post 1 and the live posts they answer', () => {
    seedPost(db, { thread: OLD, no: 1, seq: 1, text: 'first' });
    seedPost(db, { thread: OLD, no: 2, seq: 2, text: 'long', body: null });
    seedPost(db, { thread: OLD, no: 3, seq: 3, text: 'gone', deletedAt: 5 });
    seedPost(db, { thread: OLD, no: 4, seq: 4, text: 'mine', createdAt: 100 });
    seedPost(db, { thread: OLD, no: 5, seq: 5, text: 'not picked' });
    for (const to of [2, 3]) reply(OLD, 4, to);
    expect(sampled([OLD, 4], [OLD, 3])).toEqual([
      {
        thread_id: OLD,
        no: 4,
        created_at: '1970-01-01T00:00:00.100Z',
        title: 'the old one',
        opening: 'first',
        answered: [{ no: 2, body: 'long', is_cut: 1 }],
        body: 'mine',
        is_cut: false,
        topic: null,
        manner: null,
      },
    ]);
  });

  it('keeps threads with the same numbers apart, and the answers of each post', () => {
    for (const [index, thread] of [OLD, NEW].entries()) {
      for (const no of [1, 2, 3, 4]) seedPost(db, { thread, no, seq: index * 10 + no, text: `${index}-${no}` });
      reply(thread, 3, index + 1);
      reply(thread, 4, 3);
    }
    expect(sampled([NEW, 3])).toMatchObject([{ thread_id: NEW, title: NEW, opening: '1-1', answered: [{ no: 2, body: '1-2' }], body: '1-3' }]);
    expect(sampled([OLD, 3])).toMatchObject([{ thread_id: OLD, opening: '0-1', answered: [{ no: 1, body: '0-1' }], body: '0-3' }]);
  });

  it('takes the body, else the search text, else the start', () => {
    seedPost(db, { thread: OLD, no: 1, seq: 1, text: 'start 1', body: null, searchText: 'search 1' });
    seedPost(db, { thread: OLD, no: 2, seq: 2, text: 'start 2', body: 'whole 2', searchText: 'search 2' });
    seedPost(db, { thread: OLD, no: 3, seq: 3, text: 'start 3', body: null, searchText: 'search 3' });
    seedPost(db, { thread: NEW, no: 1, seq: 4, text: 'start 4', body: 'whole 4', searchText: 'search 4' });
    seedPost(db, { thread: OTHER, no: 1, seq: 5, text: 'start 5', body: null });
    for (const to of [1, 2]) reply(OLD, 3, to);
    const answered = [
      { no: 1, body: 'search 1', is_cut: 1 },
      { no: 2, body: 'whole 2', is_cut: 0 },
    ];
    expect(sampled([OLD, 3])).toMatchObject([{ opening: 'search 1', answered, body: 'search 3', is_cut: true }]);
    expect(sampled([OLD, 2])).toMatchObject([{ body: 'whole 2', is_cut: false }]);
    expect(sampled([NEW, 1])).toMatchObject([{ opening: 'whole 4' }]);
    expect(sampled([OTHER, 1])).toMatchObject([{ opening: 'start 5' }]);
  });

  it('gives no post 1 when it is deleted, and marks a body in R2', () => {
    seedPost(db, { thread: OLD, no: 1, seq: 1, text: 'first', deletedAt: 5 });
    seedPost(db, { thread: OLD, no: 2, seq: 2, text: 'the start', body: null });
    expect(sampled([OLD, 2])).toMatchObject([{ opening: null, answered: [], body: 'the start', is_cut: true }]);
  });
});
