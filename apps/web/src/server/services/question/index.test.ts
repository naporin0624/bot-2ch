import { createHmac } from 'node:crypto';
import { BoardNotFoundError, PrincipalBannedError, StorageUnavailableError, ThreadNotFoundError, ValidationError } from '@bot-2ch/domain/errors';
import { encodeLatestCursor } from '@bot-2ch/domain/latest-cursor';
import type { BoardSlug, QuestionState } from '@bot-2ch/domain/model';
import type { PostFact, PostKey } from '@bot-2ch/domain/question';
import { formatTrip } from '@bot-2ch/domain/trip';
import { err, errAsync, ok, okAsync } from 'neverthrow';
import { describe, expect, it, vi } from 'vitest';
import type { PostSummaryRow, QuestionRepository } from '../../repositories/ports';
import type { WriteGuard } from '../moderation/write-guard';
import { ALICE, fakeBoards, fakeThreads, no, NOW, OTHER_ID, SLUG, THREAD_ID, threadRecord } from '../write.fixture';
import { createQuestionService } from './index';

const SECRET = 'sentinel-secret';
const hmac = async (message: string) => new Uint8Array(createHmac('sha256', 'pepper').update(message).digest());
const TRIP = formatTrip(new Uint8Array(createHmac('sha256', 'pepper').update(SECRET).digest()));
const GONE = 'gone' as BoardSlug;
const Q: PostKey = { threadID: THREAD_ID, no: no(1) };
const A: PostKey = { threadID: OTHER_ID, no: no(4) };
const INPUT = { question: Q, answer: A, author: `bot#${SECRET}` };
const REOPEN = { question: Q, answers: [A], author: `bot#${SECRET}` };
const answered: QuestionState = { kind: 'answered', answeredBy: [{ ...A, board: SLUG, title: 't' }] };
const fact = (post: PostKey, fields: Partial<PostFact> = {}): PostFact => ({ ...post, trip: TRIP, question: true, live: true, answers: 0, answerOf: 0, ...fields });
const row = (seq: number): PostSummaryRow => ({ seq, threadID: THREAD_ID, board: SLUG, title: 't', no: no(seq), author: { name: 'a', trip: TRIP }, excerpt: 'e', createdAt: NOW });
const NO_TRIP = err(new ValidationError([{ path: 'author', message: 'pass name#secret: a trip is needed here' }]));

const setup = () => {
  const questions = {
    listOpen: vi.fn<QuestionRepository['listOpen']>(() => okAsync([])),
    countOpen: vi.fn<QuestionRepository['countOpen']>(() => okAsync(3)),
    link: vi.fn<QuestionRepository['link']>(() => okAsync({ posts: [fact(Q), fact(A)], links: [{ ...A, rejected: false }], state: answered })),
    reject: vi.fn<QuestionRepository['reject']>(() => okAsync({ posts: [fact(Q)], links: [{ ...A, rejected: true }], state: { kind: 'open' } })),
  };
  const guard = vi.fn<WriteGuard>(() => okAsync(undefined));
  const threads = fakeThreads();
  const boards = fakeBoards();
  boards.require.mockImplementation((slug) => (slug === SLUG ? okAsync({ slug, title: 'n', description: '', createdAt: 1, lastPostedAt: 1 }) : errAsync(new BoardNotFoundError(slug))));
  return { questions, guard, threads, boards, service: createQuestionService({ questions, guard, threads, boards, hmac, now: () => NOW }) };
};

describe('question.countOpen', () => {
  it('counts among the newest questions only', async () => {
    const { service, questions } = setup();

    expect(await service.countOpen({ board: SLUG, exceptTrip: TRIP })).toEqual(ok(3));
    expect(questions.countOpen).toHaveBeenCalledExactlyOnceWith({ board: SLUG, exceptTrip: TRIP }, 200);
  });
});

describe('question.link', () => {
  it('links under the trip of the secret, never the secret, and answers the state after it', async () => {
    const { service, questions } = setup();

    expect(await service.link(ALICE, INPUT)).toEqual(ok(answered));
    expect(questions.link).toHaveBeenCalledExactlyOnceWith(Q, A, { trip: TRIP, principal: ALICE, now: NOW });
    expect(JSON.stringify(questions.link.mock.calls)).not.toContain(SECRET);
  });

  it('refuses with the reason the facts give', async () => {
    const { service, questions } = setup();
    questions.link.mockReturnValue(okAsync({ posts: [fact(Q, { question: false }), fact(A)], links: [], state: { kind: 'open' } }));

    expect(await service.link(ALICE, INPUT)).toEqual(err(new ValidationError([{ path: 'no', message: `post 1 of thread ${THREAD_ID} is not marked as a question` }])));
  });

  it('refuses an answer that was rejected before', async () => {
    const { service, questions } = setup();
    questions.link.mockReturnValue(okAsync({ posts: [fact(Q), fact(A)], links: [{ ...A, rejected: true }], state: { kind: 'open' } }));

    expect((await service.link(ALICE, INPUT))._unsafeUnwrapErr()).toBeInstanceOf(ValidationError);
  });
});

describe('question.reopen', () => {
  it('rejects the named answers as the asker', async () => {
    const { service, questions } = setup();

    expect(await service.reopen(ALICE, REOPEN)).toEqual(ok({ kind: 'open' }));
    expect(questions.reject).toHaveBeenCalledExactlyOnceWith(Q, [A], TRIP, NOW);
  });

  it('refuses anyone else', async () => {
    const { service, questions } = setup();
    questions.reject.mockReturnValue(okAsync({ posts: [fact(Q, { trip: null })], links: [{ ...A, rejected: false }], state: answered }));

    expect(await service.reopen(ALICE, REOPEN)).toEqual(err(new ValidationError([{ path: 'author', message: 'only the trip that asked can reopen the question' }])));
  });
});

describe('who may write', () => {
  it('needs a trip', async () => {
    const { service, questions } = setup();

    expect(await service.link(ALICE, { ...INPUT, author: 'bot' })).toEqual(NO_TRIP);
    expect(await service.reopen(ALICE, { ...REOPEN, author: 'bot' })).toEqual(NO_TRIP);
    expect([questions.link.mock.calls, questions.reject.mock.calls]).toEqual([[], []]);
  });

  it('asks the write guard first', async () => {
    const { service, guard, questions } = setup();
    guard.mockReturnValue(errAsync(new PrincipalBannedError(ALICE)));

    expect((await service.link(ALICE, { ...INPUT, author: 'bot' }))._unsafeUnwrapErr()).toBeInstanceOf(PrincipalBannedError);
    expect((await service.reopen(ALICE, REOPEN))._unsafeUnwrapErr()).toBeInstanceOf(PrincipalBannedError);
    expect(guard.mock.calls).toEqual([[ALICE], [ALICE]]);
    expect([questions.link.mock.calls, questions.reject.mock.calls]).toEqual([[], []]);
  });
});

describe('question.listOpen', () => {
  it('reads one more than the page to know whether another follows', async () => {
    const { service, questions, boards, threads } = setup();
    questions.listOpen.mockReturnValue(okAsync([row(9), row(7), row(5)]));

    expect(await service.listOpen({ limit: 2 })).toEqual(ok({ questions: [row(9), row(7)], nextCursor: encodeLatestCursor({ seq: 7 }) }));
    expect(questions.listOpen).toHaveBeenCalledExactlyOnceWith({}, undefined, 3);
    expect([boards.require.mock.calls, threads.require.mock.calls]).toEqual([[], []]);
  });

  it('goes on below the cursor, 50 at a time unless asked', async () => {
    const { service, questions } = setup();

    expect(await service.listOpen({ board: SLUG, cursor: encodeLatestCursor({ seq: 7 }) })).toEqual(ok({ questions: [], nextCursor: null }));
    expect(questions.listOpen).toHaveBeenCalledExactlyOnceWith({ board: SLUG }, 7, 51);
  });

  it('refuses a cursor it did not make', async () => {
    const { service, questions } = setup();

    expect((await service.listOpen({ cursor: 'nope' }))._unsafeUnwrapErr()).toBeInstanceOf(ValidationError);
    expect(questions.listOpen).not.toHaveBeenCalled();
  });

  it('lists a live thread, and says when the board or the thread is not there', async () => {
    const { service, questions, threads } = setup();

    expect((await service.listOpen({ threadID: THREAD_ID })).isOk()).toBe(true);
    expect(questions.listOpen).toHaveBeenCalledExactlyOnceWith({ threadID: THREAD_ID }, undefined, 51);
    expect(await service.listOpen({ board: GONE })).toEqual(err(new BoardNotFoundError(GONE)));
    expect(await service.listOpen({ threadID: OTHER_ID })).toEqual(err(new ThreadNotFoundError(OTHER_ID)));
    threads.require.mockReturnValue(okAsync(threadRecord({ state: { kind: 'deleted', deletedAt: 1 } })));
    expect(await service.listOpen({ threadID: THREAD_ID })).toEqual(err(new ThreadNotFoundError(THREAD_ID)));
    expect(questions.listOpen).toHaveBeenCalledOnce();
  });

  it('counts a thread on a deleted board as gone, but not one whose board cannot be read', async () => {
    const { service, boards } = setup();
    boards.require.mockReturnValueOnce(errAsync(new BoardNotFoundError(SLUG)));
    expect(await service.listOpen({ threadID: THREAD_ID })).toEqual(err(new ThreadNotFoundError(THREAD_ID)));

    const outage = new StorageUnavailableError();
    boards.require.mockReturnValueOnce(errAsync(outage));
    expect((await service.listOpen({ threadID: THREAD_ID }))._unsafeUnwrapErr()).toBe(outage);
  });
});
