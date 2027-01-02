import { err, ok } from 'neverthrow';
import { describe, expect, it } from 'vitest';
import { ValidationError } from './errors';
import { MAX_ANSWERED_QUESTIONS, MAX_LIVE_ANSWERS } from './limits';
import type { BoardSlug, PostNo, PostRef, ThreadID, Trip } from './model';
import { answersSchema, checkAnswers, checkLink, checkQuestionMark, checkReopen, linkAnswerInput, linksWithin, listOpenQuestionsInput, MAX_ANSWERS, reopenQuestionInput } from './question';
import type { AnswerLink, PostFact, PostKey } from './question';

const MINE = 'AbCdEfGhIj' as Trip;
const YOURS = 'KlMnOpQrSt' as Trip;
const T1 = '01JFZ8Y3X5K7M9N0P1Q2R3S4TA' as ThreadID;
const T2 = '01JFZ8Y3X5K7M9N0P1Q2R3S4TB' as ThreadID;
const key = (n: number, threadID: ThreadID = T1): PostKey => ({ threadID, no: n as PostNo });
const fact = (post: PostKey, fields: Partial<PostFact> = {}): PostFact => ({ ...post, trip: MINE, question: true, live: true, answers: 0, answerOf: 0, ...fields });
const link = (answer: PostKey, rejected = false): AnswerLink => ({ ...answer, rejected });
const refused = (...issues: readonly (readonly [string, string])[]) => err(new ValidationError(issues.map(([path, message]) => ({ path, message }))));

describe('checkQuestionMark', () => {
  it('needs a trip only when the post is marked', () => {
    expect(checkQuestionMark(MINE, true)).toEqual(ok(undefined));
    expect(checkQuestionMark(null, false)).toEqual(ok(undefined));
    expect(checkQuestionMark(null, true)).toEqual(refused(['question', 'pass author as name#secret: only the trip that asked can reopen the question']));
  });
});

describe('checkAnswers', () => {
  it('lets any trip answer live questions, also of another thread', () => {
    expect(checkAnswers(YOURS, [key(1), key(1, T2)], [fact(key(1, T2)), fact(key(1))])).toEqual(ok(undefined));
  });

  it('refuses an author without a trip', () => {
    expect(checkAnswers(null, [key(1)], [fact(key(1))])).toEqual(refused(['answers', 'pass author as name#secret: an answer needs a trip']));
  });

  it('names every post that cannot be answered, with the reason', () => {
    expect(checkAnswers(YOURS, [key(1), key(2), key(3), key(1, T2)], [fact(key(1)), fact(key(2), { question: false }), fact(key(3), { question: false, live: false })])).toEqual(
      refused(['answers', `post 2 of thread ${T1} is not marked as a question`], ['answers', `post 3 of thread ${T1} was deleted`], ['answers', `post 1 of thread ${T2} does not exist`]),
    );
  });
});

describe('the limit of live answers', () => {
  const full = `post 1 of thread ${T1} already has ${MAX_LIVE_ANSWERS} answers, the most a question can have`;
  const asked = (answers: number) => fact(key(1), { answers });
  const linkTo = (answers: number, links: readonly AnswerLink[] = []) => checkLink(key(1), key(5), [asked(answers), fact(key(5))], links);

  it('refuses one more, for a new post and for an existing one', () => {
    expect(checkAnswers(YOURS, [key(1)], [asked(MAX_LIVE_ANSWERS - 1)])).toEqual(ok(undefined));
    expect(checkAnswers(YOURS, [key(1)], [asked(MAX_LIVE_ANSWERS)])).toEqual(refused(['answers', full]));
    expect(linkTo(MAX_LIVE_ANSWERS - 1)).toEqual(ok(undefined));
    expect(linkTo(MAX_LIVE_ANSWERS, [link(key(6))])).toEqual(refused(['no', full]));
  });

  it('lets a resent link through when it is one of them', () => {
    expect(linkTo(MAX_LIVE_ANSWERS, [link(key(6)), link(key(5))])).toEqual(ok(undefined));
  });
});

describe('the limit of questions a post answers', () => {
  const answering = (answerOf: number, links: readonly AnswerLink[] = []) => checkLink(key(1), key(5), [fact(key(1)), fact(key(5), { answerOf })], links);

  it('refuses one more link of a post, and lets a resent one through', () => {
    expect(answering(MAX_ANSWERED_QUESTIONS - 1)).toEqual(ok(undefined));
    expect(answering(MAX_ANSWERED_QUESTIONS, [link(key(6))])).toEqual(
      refused(['answer_no', `post 5 of thread ${T1} is linked to ${MAX_ANSWERED_QUESTIONS} questions already, the most a post can answer`]),
    );
    expect(answering(MAX_ANSWERED_QUESTIONS, [link(key(6)), link(key(5))])).toEqual(ok(undefined));
  });
});

describe('checkLink', () => {
  const question = key(1);
  const answer = key(5, T2);
  const facts = [fact(question), fact(answer, { question: false, trip: null })];

  it('accepts a live question and any other live post, linked already or not', () => {
    expect(checkLink(question, answer, facts, [link(answer)])).toEqual(ok(undefined));
    expect(checkLink(question, answer, facts, [])).toEqual(ok(undefined));
  });

  it('refuses a post as its own answer', () => {
    expect(checkLink(question, question, facts, [])).toEqual(refused(['answer_no', 'a post cannot answer itself']));
  });

  it('allows the same number in another thread', () => {
    expect(checkLink(question, key(1, T2), [fact(question), fact(key(1, T2))], [])).toEqual(ok(undefined));
  });

  it('gives the reasons for both posts', () => {
    expect(checkLink(question, answer, [fact(question, { question: false }), fact(answer, { live: false })], [])).toEqual(
      refused(['no', `post 1 of thread ${T1} is not marked as a question`], ['answer_no', `post 5 of thread ${T2} was deleted`]),
    );
    expect(checkLink(question, answer, [], [])).toEqual(refused(['no', `post 1 of thread ${T1} does not exist`], ['answer_no', `post 5 of thread ${T2} does not exist`]));
  });

  it('never links an answer again that the asker rejected', () => {
    expect(checkLink(question, answer, facts, [link(key(5)), link(answer, true)])).toEqual(
      refused(['answer_no', `the asker rejected post 5 of thread ${T2} as an answer: write a new post with \`answers\`, or link another one`]),
    );
    expect(checkLink(question, answer, facts, [link(key(5), true), link(key(6, T2), true)])).toEqual(ok(undefined));
  });
});

describe('checkReopen', () => {
  const question = key(1);
  const facts = [fact(question)];

  it('lets the asker reject linked answers, also again', () => {
    expect(checkReopen(MINE, question, [key(2), key(3, T2)], facts, [link(key(3, T2), true), link(key(2)), link(key(4))])).toEqual(ok(undefined));
  });

  it('refuses every other trip', () => {
    expect(checkReopen(YOURS, question, [key(2)], facts, [link(key(2))])).toEqual(refused(['author', 'only the trip that asked can reopen the question']));
  });

  it('refuses a post that is no live question before it looks at the trip', () => {
    expect(checkReopen(YOURS, question, [key(2)], [fact(question, { question: false })], [])).toEqual(refused(['no', `post 1 of thread ${T1} is not marked as a question`]));
  });

  it('names the posts that are not linked', () => {
    expect(checkReopen(MINE, question, [key(2), key(2, T2), key(3)], facts, [link(key(2))])).toEqual(
      refused(['answers', `post 2 of thread ${T2} is not linked as an answer`], ['answers', `post 3 of thread ${T1} is not linked as an answer`]),
    );
  });
});

describe('linksWithin', () => {
  const ref = (threadID: ThreadID, n: number): PostRef => ({ threadID, no: n as PostNo, board: 'news' as BoardSlug, title: 't' });

  it('keeps only the references inside the thread', () => {
    expect(linksWithin(T1, { question: { kind: 'answered', answeredBy: [ref(T2, 1), ref(T1, 2)] }, answers: [ref(T1, 3), ref(T2, 4)] })).toEqual({
      question: { kind: 'answered', answeredBy: [ref(T1, 2)] },
      answers: [ref(T1, 3)],
    });
  });

  it('gives an open question and one answered elsewhere the same nothing', () => {
    expect(Object.keys(linksWithin(T1, { question: { kind: 'open' } }))).toEqual([]);
    expect(Object.keys(linksWithin(T1, { question: { kind: 'answered', answeredBy: [ref(T2, 1)] } }))).toEqual([]);
  });

  it('adds nothing to a post without marks', () => {
    expect(Object.keys(linksWithin(T1, {}))).toEqual([]);
    expect(Object.keys(linksWithin(T1, { answers: [ref(T2, 1)] }))).toEqual([]);
  });
});

describe('the inputs', () => {
  const wire = (n: number, threadID: string = T1) => ({ thread_id: threadID, no: n });

  it('drops repeated answers before it counts them', () => {
    expect(answersSchema.parse([wire(1), wire(2), wire(1), wire(1, T2)])).toEqual([wire(1), wire(2), wire(1, T2)]);
    const most = Array.from({ length: MAX_ANSWERS }, (_, index) => wire(index + 1));
    expect(answersSchema.safeParse([...most, wire(1)]).success).toBe(true);
    expect(answersSchema.safeParse([...most, wire(MAX_ANSWERS + 1)]).error?.issues.map((issue) => issue.message)).toEqual([`at most ${MAX_ANSWERS} different posts`]);
  });

  it('bounds the raw list too', () => {
    const repeated = (length: number) => Array.from({ length }, () => wire(1));
    expect(answersSchema.safeParse(repeated(4 * MAX_ANSWERS)).success).toBe(true);
    expect(answersSchema.safeParse(repeated(4 * MAX_ANSWERS + 1)).success).toBe(false);
  });

  it('takes an answer of the same thread or of another one', () => {
    const base = { thread_id: T1, no: 1, answer_no: 2, author: 'a#b' };
    expect(linkAnswerInput.parse(base)).toEqual(base);
    expect(linkAnswerInput.parse({ ...base, answer_thread_id: T2 })).toEqual({ ...base, answer_thread_id: T2 });
  });

  it('needs at least one answer to reject', () => {
    const base = { thread_id: T1, no: 1, author: 'a#b' };
    expect(reopenQuestionInput.safeParse({ ...base, answers: [] }).error?.issues.map((issue) => issue.message)).toEqual(['name at least one answer to reject']);
    expect(reopenQuestionInput.parse({ ...base, answers: [wire(2)] })).toEqual({ ...base, answers: [wire(2)] });
  });

  it('lists with every filter optional, but not a board and a thread together', () => {
    expect(listOpenQuestionsInput.parse({})).toEqual({});
    expect(listOpenQuestionsInput.parse({ board: 'news', limit: 100, cursor: 'c' })).toEqual({ board: 'news', limit: 100, cursor: 'c' });
    expect(listOpenQuestionsInput.parse({ thread_id: T1 })).toEqual({ thread_id: T1 });
    expect(listOpenQuestionsInput.safeParse({ limit: 101 }).success).toBe(false);
    expect(listOpenQuestionsInput.safeParse({ board: 'news', thread_id: T1 }).error?.issues.map(({ path, message }) => ({ path, message }))).toEqual([
      { path: ['thread_id'], message: 'pass either board or thread_id, not both' },
    ]);
  });
});
