import type { DatabaseSync } from 'node:sqlite';
import { MAX_ANSWERED_QUESTIONS, MAX_LIVE_ANSWERS } from '@bot-2ch/domain/limits';
import type { BoardSlug, PostNo, ThreadID, Trip } from '@bot-2ch/domain/model';
import type { PostKey } from '@bot-2ch/domain/question';
import { MAX_OUTLINE_QUESTIONS } from '@bot-2ch/domain/thread-outline';
import { beforeEach, describe, expect, it } from 'vitest';
import type { AnswerWriter } from './questions-sql';
import { answerableQuestionSQL, answerLinksSQL, countOpenQuestionsSQL, linkAnswerSQL, openQuestionsSQL, postFactsSQL, questionLinksSQL, rejectAnswersSQL, threadQuestionsSQL } from './questions-sql';
import { migratedSQLite, rowsOf, seedBoard, seedPost, seedThread } from './sqlite.fixture';

const MINE = 'AbCdEfGhIj' as Trip;
const YOURS = 'KlMnOpQrSt' as Trip;
const key = (thread: string, no: number): PostKey => ({ threadID: thread as ThreadID, no: no as PostNo });
const by = (now = 1): AnswerWriter => ({ trip: YOURS, principal: 'p', now });

let db: DatabaseSync;

const ask = (thread: string, no: number, seq: number, trip: string = MINE): void => {
  seedPost(db, { thread, no, seq, text: `q${seq}`, trip });
  db.prepare('INSERT INTO post_questions (thread_id, no, seq) VALUES (?, ?, ?)').run(thread, no, seq);
};
const link = (question: PostKey, answer: PostKey, now = 1) => rowsOf(db, linkAnswerSQL(question, answer, by(now))).length;
const reject = (question: PostKey, names: readonly PostKey[], trip: Trip = MINE) => rowsOf(db, rejectAnswersSQL(question, names, trip, 9)).length;
const kinds = (...posts: readonly PostKey[]) =>
  rowsOf<{ kind: string; thread_id: string; no: number; ref_thread_id: string | null; ref_no: number | null }>(db, questionLinksSQL(posts)).map((row) =>
    [row.kind, row.thread_id, row.no, row.ref_thread_id, row.ref_no].filter((value) => value !== null).join(' '),
  );
const open = (filter: { board?: string; threadID?: string } = {}, before?: number, limit = 10) =>
  rowsOf<{ seq: number }>(
    db,
    openQuestionsSQL(
      { ...(filter.board === undefined ? {} : { board: filter.board as BoardSlug }), ...(filter.threadID === undefined ? {} : { threadID: filter.threadID as ThreadID }) },
      before,
      limit,
    ),
  ).map((row) => row.seq);
const remove = (table: 'posts' | 'threads' | 'boards', where: string) => db.exec(`UPDATE ${table} SET deleted_at = 1 WHERE ${where}`);
const planOf = ({ sql, binds }: ReturnType<typeof questionLinksSQL>) => (db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...binds) as { detail: string }[]).map((row) => row.detail).join('\n');

const Q = key('T1', 1);

beforeEach(() => {
  db = migratedSQLite();
  seedBoard(db, { slug: 'b1', createdAt: 0 });
  seedBoard(db, { slug: 'b2', createdAt: 0 });
  seedThread(db, { id: 'T1', board: 'b1', title: 'one', createdAt: 0, lastPostedAt: 0 });
  seedThread(db, { id: 'T2', board: 'b2', title: 'two', createdAt: 0, lastPostedAt: 0 });
  ask('T1', 1, 1);
  seedPost(db, { thread: 'T1', no: 2, seq: 2, text: 'plain' });
  seedPost(db, { thread: 'T2', no: 1, seq: 3, text: 'other', trip: YOURS });
});

describe('linkAnswerSQL', () => {
  it('links a live post of any thread once, and keeps who linked it', () => {
    expect([link(Q, key('T2', 1)), link(Q, key('T2', 1), 2), link(Q, key('T1', 2))]).toEqual([1, 0, 1]);
    expect(db.prepare('SELECT * FROM post_answers ORDER BY answer_thread_id DESC').get()).toEqual({
      question_thread_id: 'T1',
      question_no: 1,
      answer_thread_id: 'T2',
      answer_no: 1,
      linked_by_trip: YOURS,
      linked_by_principal: 'p',
      linked_at: 1,
      rejected_at: null,
    });
  });

  it('links nothing to itself, to a post that is no question, or to one that does not exist', () => {
    expect([link(Q, Q), link(key('T1', 2), Q), link(Q, key('T1', 9)), link(key('T9', 1), Q)]).toEqual([0, 0, 0, 0]);
  });

  it.each([
    ['question', 'posts', "thread_id = 'T1'"],
    ['question thread', 'threads', "id = 'T1'"],
    ['question board', 'boards', "slug = 'b1'"],
    ['answer', 'posts', "thread_id = 'T2'"],
    ['answer thread', 'threads', "id = 'T2'"],
    ['answer board', 'boards', "slug = 'b2'"],
  ] as const)('links nothing once the %s was deleted', (_name, table, where) => {
    remove(table, where);
    expect(link(Q, key('T2', 1))).toBe(0);
  });
});

describe('the limit of live answers', () => {
  const FIRST = 10;
  const answer = (index: number) => key('T2', FIRST + index);
  const takesMore = () => rowsOf(db, { sql: answerableQuestionSQL('?1', '?2'), binds: [Q.threadID, Q.no] }).length === 1;

  beforeEach(() => {
    for (let index = 0; index <= MAX_LIVE_ANSWERS; index += 1) seedPost(db, { thread: 'T2', no: FIRST + index, seq: 100 + index, text: 'a' });
    for (let index = 0; index < MAX_LIVE_ANSWERS - 1; index += 1) link(Q, answer(index));
  });

  it('takes the last one and refuses the next, whatever other questions have', () => {
    ask('T1', 3, 5);

    expect([takesMore(), link(Q, answer(MAX_LIVE_ANSWERS - 1)), takesMore(), link(Q, answer(MAX_LIVE_ANSWERS))]).toEqual([true, 1, false, 0]);
    expect(kinds(Q)).toHaveLength(1 + MAX_LIVE_ANSWERS);
    expect(link(key('T1', 3), answer(MAX_LIVE_ANSWERS))).toBe(1);
  });

  it.each([
    ['rejected', () => reject(Q, [answer(0)])],
    ['deleted', () => remove('posts', `thread_id = 'T2' AND no = ${FIRST}`)],
  ])('has room again once an answer was %s', (_name, drop) => {
    link(Q, answer(MAX_LIVE_ANSWERS - 1));
    drop();

    expect([link(Q, answer(MAX_LIVE_ANSWERS)), takesMore()]).toEqual([1, false]);
  });
});

describe('the questions a post answers', () => {
  const FIRST = 10;
  const question = (index: number) => key('T1', FIRST + index);
  const answer = key('T2', 1);

  beforeEach(() => {
    for (let index = 0; index <= MAX_ANSWERED_QUESTIONS; index += 1) ask('T1', FIRST + index, 100 + index);
    for (let index = 0; index < MAX_ANSWERED_QUESTIONS - 1; index += 1) link(question(index), answer);
  });

  it('are at most so many, and another post can still answer', () => {
    const [last, next] = [question(MAX_ANSWERED_QUESTIONS - 1), question(MAX_ANSWERED_QUESTIONS)];

    expect([link(last, answer), link(next, answer), link(next, key('T1', 2))]).toEqual([1, 0, 1]);
    expect(kinds(answer)).toHaveLength(MAX_ANSWERED_QUESTIONS);
  });

  it.each([
    ['rejected link', () => reject(question(0), [answer])],
    ['deleted question', () => remove('posts', `thread_id = 'T1' AND no = ${FIRST}`)],
  ])('keep counting a %s, which a read still looks at', (_name, drop) => {
    link(question(MAX_ANSWERED_QUESTIONS - 1), answer);
    drop();

    expect(link(question(MAX_ANSWERED_QUESTIONS), answer)).toBe(0);
  });
});

describe('archived and full threads', () => {
  it.each(['is_archived = 1', 'post_count = 1000'])('take links and reopens with %s', (state) => {
    db.exec(`UPDATE threads SET ${state}`);

    expect([link(Q, key('T2', 1)), kinds(Q).length, reject(Q, [key('T2', 1)]), open()]).toEqual([1, 2, 1, [1]]);
  });
});

describe('rejectAnswersSQL', () => {
  beforeEach(() => {
    link(Q, key('T2', 1));
    link(Q, key('T1', 2));
  });

  it('rejects the named answers only, and once', () => {
    expect(reject(Q, [key('T2', 1)])).toBe(1);
    expect(reject(Q, [key('T2', 1)])).toBe(0);
    expect(rowsOf(db, answerLinksSQL(Q))).toEqual([
      { answer_thread_id: 'T1', answer_no: 2, rejected: 0 },
      { answer_thread_id: 'T2', answer_no: 1, rejected: 1 },
    ]);
    expect(db.prepare('SELECT rejected_at FROM post_answers WHERE rejected_at IS NOT NULL').all()).toEqual([{ rejected_at: 9 }]);
  });

  it('never brings a rejected answer back', () => {
    reject(Q, [key('T2', 1)]);
    expect(link(Q, key('T2', 1))).toBe(0);
    expect(kinds(Q)).toEqual(['question T1 1', 'answered_by T1 1 T1 2']);
  });

  it('writes nothing for another trip, a deleted question, or when one of the names is not linked', () => {
    expect(reject(Q, [key('T2', 1)], YOURS)).toBe(0);
    expect(reject(Q, [key('T2', 1), key('T2', 7)])).toBe(0);
    remove('threads', "id = 'T1'");
    expect(reject(Q, [key('T2', 1)])).toBe(0);
  });

  it('finishes a reopen that names one rejected before', () => {
    reject(Q, [key('T2', 1)]);
    expect(reject(Q, [key('T2', 1), key('T1', 2)])).toBe(1);
  });

  it('leaves the answers of other questions', () => {
    ask('T1', 3, 5);
    link(key('T1', 3), key('T2', 1));
    reject(Q, [key('T2', 1)]);
    expect(kinds(key('T1', 3))).toEqual(['question T1 3', 'answered_by T1 3 T2 1']);
  });
});

describe('questionLinksSQL', () => {
  it('reads the mark, the answers of a question, and the questions of an answer, the first linked first', () => {
    ask('T2', 2, 4);
    link(Q, key('T2', 1), 5);
    link(Q, key('T1', 2), 4);
    link(key('T2', 2), key('T1', 2), 3);

    expect(kinds(Q)).toEqual(['question T1 1', 'answered_by T1 1 T1 2', 'answered_by T1 1 T2 1']);
    expect(kinds(key('T1', 2))).toEqual(['answers T1 2 T2 2', 'answers T1 2 T1 1']);
    expect(kinds(key('T2', 1), key('T2', 2)).toSorted()).toEqual(['answered_by T2 2 T1 2', 'answers T2 1 T1 1', 'question T2 2']);
  });

  it('gives the board and the title of the other post', () => {
    link(Q, key('T2', 1));
    expect(rowsOf(db, questionLinksSQL([Q]))[1]).toMatchObject({ ref_board: 'b2', ref_title: 'two' });
    expect(rowsOf(db, questionLinksSQL([key('T2', 1)]))[0]).toMatchObject({ ref_board: 'b1', ref_title: 'one' });
  });

  it.each([
    ['post', 'posts', "thread_id = 'T1' AND no = 1", "thread_id = 'T2' AND no = 1"],
    ['thread', 'threads', "id = 'T1'", "id = 'T2'"],
    ['board', 'boards', "slug = 'b1'", "slug = 'b2'"],
  ] as const)('leaves out a reference whose %s was deleted, in both directions', (_name, table, question, answer) => {
    link(Q, key('T2', 1));
    remove(table, answer);
    expect(kinds(Q)).toEqual(['question T1 1']);
    remove(table, question);
    expect(kinds(key('T2', 1))).toEqual([]);
  });

  it('leaves out a rejected answer in both directions', () => {
    link(Q, key('T2', 1));
    reject(Q, [key('T2', 1)]);
    expect([kinds(Q), kinds(key('T2', 1))]).toEqual([['question T1 1'], []]);
  });

  it('looks everything up on an index', () => {
    const plan = planOf(questionLinksSQL([Q]));
    expect(plan).toMatch(/SEARCH a USING INDEX sqlite_autoindex_post_answers_1/);
    expect(plan).toMatch(/SEARCH a USING INDEX post_answers_answer_idx/);
    expect(plan).not.toMatch(/\bSCAN (?!k\b)/);
  });
});

describe('postFactsSQL', () => {
  it('reads the trip, the mark, the live answers and whether each post that exists is live', () => {
    link(Q, key('T2', 1));
    link(Q, key('T1', 2));
    remove('boards', "slug = 'b2'");
    expect(rowsOf(db, postFactsSQL([key('T2', 1), Q, key('T1', 2), key('T1', 8)]))).toEqual([
      { thread_id: 'T2', no: 1, author_trip: YOURS, question: 0, live: 0, answers: 0, answer_of: 1 },
      { thread_id: 'T1', no: 1, author_trip: MINE, question: 1, live: 1, answers: 1, answer_of: 0 },
      { thread_id: 'T1', no: 2, author_trip: null, question: 0, live: 1, answers: 0, answer_of: 1 },
    ]);
  });
});

describe('openQuestionsSQL', () => {
  beforeEach(() => {
    ask('T2', 2, 10);
    ask('T1', 3, 11);
  });

  it('lists the newest first, page by page', () => {
    expect(open()).toEqual([11, 10, 1]);
    expect(open({}, undefined, 2)).toEqual([11, 10]);
    expect(open({}, 10)).toEqual([1]);
  });

  it('stays inside a board or a thread', () => {
    expect([open({ board: 'b1' }), open({ threadID: 'T2' }), open({ threadID: 'T1' }, 11)]).toEqual([[11, 1], [10], [1]]);
  });

  it('gives the post with its thread and board', () => {
    expect(rowsOf(db, openQuestionsSQL({ threadID: 'T2' as ThreadID }, undefined, 1))).toEqual([
      { seq: 10, thread_id: 'T2', board_slug: 'b2', title: 'two', no: 2, author_name: 'a', author_trip: MINE, excerpt: 'q10', created_at: 100 },
    ]);
  });

  it.each([
    ['posts', "thread_id = 'T2'"],
    ['threads', "id = 'T2'"],
    ['boards', "slug = 'b2'"],
  ] as const)('leaves out a question deleted with its %s', (table, where) => {
    remove(table, where);
    expect(open()).toEqual([11, 1]);
  });

  it('lists a question exactly when a read shows no answer: linked, deleted, rejected, linked again', () => {
    const listed = () => open().includes(1);
    const answered = () => kinds(Q).some((kind) => kind.startsWith('answered_by'));
    const both = () => [listed(), answered()];

    link(Q, key('T2', 1));
    expect(both()).toEqual([false, true]);
    remove('threads', "id = 'T2'");
    expect(both()).toEqual([true, false]);
    link(Q, key('T1', 2));
    expect(both()).toEqual([false, true]);
    reject(Q, [key('T1', 2)]);
    expect(both()).toEqual([true, false]);
    link(Q, key('T1', 3));
    expect(both()).toEqual([false, true]);
  });

  it('walks the questions by seq instead of sorting posts', () => {
    const plan = planOf(openQuestionsSQL({ board: 'b1' as BoardSlug }, 5, 10));
    expect(plan).toMatch(/SEARCH q USING INDEX post_questions_seq_idx \(seq<\?\)/);
    expect(plan).not.toMatch(/TEMP B-TREE/);
  });
});

describe('countOpenQuestionsSQL', () => {
  const count = (filter: Parameters<typeof countOpenQuestionsSQL>[0] = {}, newest = 10) => rowsOf<{ open: number }>(db, countOpenQuestionsSQL(filter, newest)).map((row) => row.open);

  beforeEach(() => {
    ask('T2', 2, 10, YOURS);
    ask('T1', 3, 11);
  });

  it('counts the questions openQuestionsSQL lists', () => {
    expect(count()).toEqual([open().length]);
    link(Q, key('T2', 1));
    expect(count()).toEqual([2]);
    remove('threads', "id = 'T2'");
    expect(count()).toEqual([open().length]);
  });

  it('stays inside a board, or outside some', () => {
    expect([count({ board: 'b1' as BoardSlug }), count({ excludeBoards: ['b1' as BoardSlug] }), count({ excludeBoards: ['b1' as BoardSlug, 'b2' as BoardSlug] })]).toEqual([[2], [1], [0]]);
  });

  it('leaves out the questions of a trip, and keeps those without one', () => {
    db.exec("UPDATE posts SET author_trip = NULL WHERE thread_id = 'T1' AND no = 3");
    expect([count({ exceptTrip: MINE }), count({ exceptTrip: YOURS })]).toEqual([[2], [2]]);
  });

  it('looks at the newest questions only, answered or not, before any filter', () => {
    expect([count({}, 2), count({ board: 'b2' as BoardSlug }, 1)]).toEqual([[2], [0]]);
  });

  it('reads no more than those questions and their posts by key', () => {
    const plan = planOf(countOpenQuestionsSQL({ board: 'b1' as BoardSlug }, 10));
    expect(plan).toMatch(/SCAN post_questions USING INDEX post_questions_seq_idx/);
    expect(plan).not.toMatch(/TEMP B-TREE|SCAN [ptba]\b/);
  });
});

describe('threadQuestionsSQL', () => {
  const questions = () => rowsOf<{ no: number; answers: string }>(db, threadQuestionsSQL('T1' as ThreadID)).map(({ no, answers }) => [no, JSON.parse(answers)]);

  it('lists the questions of the thread with their live answers, those of other threads too', () => {
    ask('T1', 5, 50);
    ask('T2', 6, 60);
    link(Q, key('T2', 1));
    link(Q, key('T1', 2));

    expect(questions()).toEqual([[1, [['T1', 2], ['T2', 1]]], [5, []]]); // prettier-ignore
  });

  it('leaves out rejected answers, deleted answers and deleted questions', () => {
    ask('T1', 5, 50);
    link(Q, key('T2', 1));
    link(Q, key('T1', 2));
    reject(Q, [key('T1', 2)]);
    expect(questions()).toEqual([[1, [['T2', 1]]], [5, []]]); // prettier-ignore

    remove('boards', "slug = 'b2'");
    remove('posts', "thread_id = 'T1' AND no = 5");
    expect(questions()).toEqual([[1, []]]);
  });

  it('collects the answers of the newest questions only, the ones an outline shows', () => {
    for (let index = 0; index < MAX_OUTLINE_QUESTIONS; index += 1) {
      ask('T1', 10 + index, 100 + index);
      link(key('T1', 10 + index), key('T2', 1));
    }
    link(Q, key('T2', 1));

    expect(questions().map(([n, answers]) => [n, answers.length])).toEqual([[1, 0], ...Array.from({ length: MAX_OUTLINE_QUESTIONS }, (_, index) => [10 + index, 1])]);
  });

  it('finds them through the thread', () => expect(planOf(threadQuestionsSQL('T1' as ThreadID))).toMatch(/SEARCH q USING/));
});
