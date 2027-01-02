import { env } from 'cloudflare:workers';
import { MAX_LIVE_ANSWERS } from '@bot-2ch/domain/limits';
import type { AttachmentID, BoardSlug, PostNo, ThreadID, Trip } from '@bot-2ch/domain/model';
import type { PostKey } from '@bot-2ch/domain/question';
import { createExecutionContext, waitOnExecutionContext } from 'cloudflare:test';
import { ok, okAsync } from 'neverthrow';
import { beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../../src/server/app';
import { createHostDispatch } from '../../src/server/dispatch-host';
import type { EmbeddingRepository, NewPost, PostRepository, QuestionRepository, SearchRepository } from '../../src/server/repositories/ports';
import { createBoardRepository } from '../../src/server/repositories/boards';
import type { DB } from '../../src/server/repositories/d1';
import { createEmbeddingRepository } from '../../src/server/repositories/embeddings';
import { createPostRepository } from '../../src/server/repositories/posts';
import { createQuestionRepository } from '../../src/server/repositories/questions';
import { createSearchRepository } from '../../src/server/repositories/search';
import { fakeSemanticIndex } from '../../src/server/services/embedding.fixture';
import { createSearchService } from '../../src/server/services/search';
import type { MakeServices, RealtimeService } from '../../src/server/services/types';
import { createShareApp } from '../../src/server/share-app';
import { makeWriteServices } from '../../src/server/write-services';
import { ALICE, NOW, OTHER_THREAD, resetDB, seedAttachment, seedBoard, seedThread, THREAD } from './seed';

const ASKER = 'AbCdEfGhIj' as Trip;
const HELPER = 'KlMnOpQrSt' as Trip;
const A1 = '01JFZ8Y3X5K7M9N0P1Q2R3S4A1' as AttachmentID;
const OTHER_BOARD = 'private' as BoardSlug;
const key = (n: number, threadID: ThreadID = THREAD): PostKey => ({ threadID, no: n as PostNo });
const by = { trip: HELPER, principal: ALICE, now: NOW };
const newPost = (fields: Partial<NewPost> = {}): NewPost => ({
  principal: ALICE,
  author: { name: 'bot', trip: ASKER },
  body: { kind: 'inline', text: 'hello' },
  bodyChars: 5,
  textChars: 5,
  searchText: null,
  excerpt: 'hello',
  replyTo: [],
  mentions: [],
  corrects: [],
  attachmentIDs: [],
  now: NOW,
  ...fields,
});
const question = newPost({ question: true });
const count = async (table: string) => (await env.DB.prepare(`SELECT COUNT(*) AS n FROM ${table}`).first<{ n: number }>())?.n;
const linksOf = async ({ threadID, no }: PostKey) => {
  const { state } = (await posts.require(threadID, no))._unsafeUnwrap();
  if (state.kind !== 'visible') return undefined;
  const nos = (refs: readonly PostKey[]) => refs.map((ref) => `${ref.threadID === THREAD ? 'here' : 'there'} ${ref.no}`);
  return {
    ...(state.question === undefined ? {} : { question: state.question.kind === 'open' ? [] : nos(state.question.answeredBy) }),
    ...(state.answers === undefined ? {} : { answers: nos(state.answers) }),
  };
};
const listed = async () => (await questions.listOpen({}, undefined, 10))._unsafeUnwrap().map((row) => row.no);

let db: DB;
let posts: PostRepository;
let questions: QuestionRepository;
let search: SearchRepository;
let embeddings: EmbeddingRepository;

beforeEach(async () => {
  db = await resetDB();
  posts = createPostRepository(db);
  questions = createQuestionRepository(db);
  search = createSearchRepository(db);
  embeddings = createEmbeddingRepository(db);
  await seedBoard();
  await seedBoard(OTHER_BOARD);
  await seedThread(THREAD);
  await seedThread(OTHER_THREAD, { board: OTHER_BOARD, title: 'himitsu' });
});

describe('asking and answering while writing', () => {
  it('marks only the marked post, also as the first post of a thread', async () => {
    await posts.append(THREAD, newPost());
    await posts.append(THREAD, question);
    const id = '01JFZ8Y3X5K7M9N0P1Q2R3S4TC' as ThreadID;
    expect(await posts.createThread({ id, board: OTHER_BOARD, title: 'new', post: question })).toEqual(ok({ kind: 'created' }));

    expect([await linksOf(key(1)), await linksOf(key(2)), await linksOf(key(1, id))]).toEqual([{}, { question: [] }, { question: [] }]);
    expect((await questions.listOpen({}, undefined, 10))._unsafeUnwrap().map((row) => [row.board, row.no])).toEqual([
      [OTHER_BOARD, 1],
      ['news', 2],
    ]);
  });

  it('counts the open questions of a round: by board, and without the asker’s own', async () => {
    await posts.append(THREAD, question);
    await posts.append(OTHER_THREAD, newPost({ question: true, author: { name: 'bot', trip: null } }));

    const counts = await Promise.all([
      questions.countOpen({}, 10),
      questions.countOpen({ excludeBoards: ['news' as BoardSlug] }, 10),
      questions.countOpen({ exceptTrip: ASKER }, 10),
      questions.countOpen({}, 1),
    ]);

    expect(counts).toEqual([ok(2), ok(1), ok(1), ok(1)]);
  });

  it('links a new post to questions of two threads', async () => {
    await posts.append(THREAD, question);
    await posts.append(OTHER_THREAD, question);

    expect(await posts.append(THREAD, newPost({ author: { name: 'x', trip: HELPER }, answers: [key(1), key(1, OTHER_THREAD)] }))).toEqual(ok({ kind: 'appended', no: 2 }));

    expect([await linksOf(key(1)), await linksOf(key(1, OTHER_THREAD))]).toEqual([{ question: ['here 2'] }, { question: ['here 2'] }]);
    expect((await linksOf(key(2)))?.answers?.toSorted()).toEqual(['here 1', 'there 1']);
    expect(await listed()).toEqual([]);
  });

  it('writes everything else of a post that corrects, answers and asks', async () => {
    await posts.append(THREAD, question);
    await seedAttachment(A1);

    expect(await posts.append(THREAD, newPost({ question: true, answers: [key(1)], corrects: [1 as PostNo], attachmentIDs: [A1], mentions: ['UvWxYz0123' as Trip], replyTo: [1 as PostNo] }))).toEqual(
      ok({ kind: 'appended', no: 2 }),
    );

    expect(await Promise.all(['post_questions', 'post_answers', 'post_corrections', 'post_attachments', 'post_replies', 'post_mentions'].map(count))).toEqual([2, 1, 1, 1, 1, 1]);
    expect((await env.DB.prepare('SELECT attached_at FROM attachments').first())?.['attached_at']).toBe(NOW);
  });

  it.each([
    ['a post that is no question', [key(2), key(1)], HELPER],
    ['itself', [key(2), key(3)], HELPER],
    ['a post that does not exist', [key(2), key(9)], HELPER],
    ['a thread that does not exist', [key(1, '01JFZ8Y3X5K7M9N0P1Q2R3S4TZ' as ThreadID)], HELPER],
    ['an author without a trip', [key(2)], null],
  ])('rolls everything back for %s', async (_name, answers, trip) => {
    await posts.append(THREAD, newPost());
    await posts.append(THREAD, question);

    expect(await posts.append(THREAD, newPost({ author: { name: 'x', trip }, question: true, answers }))).toEqual(ok({ kind: 'answerRejected' }));
    expect([await count('posts'), await count('post_answers'), await count('post_questions')]).toEqual([2, 0, 1]);
    expect(await env.DB.prepare('SELECT post_count FROM threads WHERE id = ?1').bind(THREAD).first()).toEqual({ post_count: 2 });
  });

  it('rolls back once the question, its thread or its board is deleted', async () => {
    await posts.append(OTHER_THREAD, question);
    const answer = newPost({ answers: [key(1, OTHER_THREAD)] });
    for (const [set, unset] of [
      ["UPDATE posts SET deleted_at = 1 WHERE thread_id = '" + OTHER_THREAD + "'", 'UPDATE posts SET deleted_at = NULL'],
      ["UPDATE threads SET deleted_at = 1 WHERE id = '" + OTHER_THREAD + "'", 'UPDATE threads SET deleted_at = NULL'],
      ["UPDATE boards SET deleted_at = 1 WHERE slug = '" + OTHER_BOARD + "'", 'UPDATE boards SET deleted_at = NULL'],
    ] as const) {
      await env.DB.prepare(set).run();
      expect(await posts.append(THREAD, answer)).toEqual(ok({ kind: 'answerRejected' }));
      await env.DB.prepare(unset).run();
    }
    expect(await posts.append(THREAD, answer)).toEqual(ok({ kind: 'appended', no: 1 }));
  });

  it('writes nothing to a full thread', async () => {
    await posts.append(OTHER_THREAD, question);
    await env.DB.prepare('UPDATE threads SET post_count = 1000 WHERE id = ?1').bind(THREAD).run();

    expect(await posts.append(THREAD, newPost({ question: true, answers: [key(1, OTHER_THREAD)] }))).toEqual(ok({ kind: 'notBumped' }));
    expect([await count('post_questions'), await count('post_answers')]).toEqual([1, 0]);
  });
});

describe('linking and rejecting later', () => {
  beforeEach(async () => {
    await posts.append(THREAD, question);
    await posts.append(OTHER_THREAD, newPost());
    await posts.append(THREAD, newPost());
  });
  const OLD = key(1, OTHER_THREAD);
  const link = async (answer: PostKey) => (await questions.link(key(1), answer, by))._unsafeUnwrap();
  const reject = async (answers: readonly PostKey[], trip = ASKER) => (await questions.reject(key(1), answers, trip, NOW))._unsafeUnwrap();
  const answeredBy = async () => (await linksOf(key(1)))?.question;

  it('links an existing post of another thread, and gives the facts and the state after it', async () => {
    expect(await link(OLD)).toEqual({
      posts: [
        { ...key(1), trip: ASKER, question: true, live: true, answers: 1, answerOf: 0 },
        { ...OLD, trip: ASKER, question: false, live: true, answers: 0, answerOf: 1 },
      ],
      links: [{ ...OLD, rejected: false }],
      state: { kind: 'answered', answeredBy: [{ ...OLD, board: OTHER_BOARD, title: 'himitsu' }] },
    });
    expect([await listed(), await linksOf(OLD)]).toEqual([[], { answers: ['here 1'] }]);
  });

  it('keeps the question answered while one answer stands, and open after the last', async () => {
    await link(OLD);
    await link(key(2));

    expect((await reject([OLD])).state).toMatchObject({ kind: 'answered', answeredBy: [key(2)] });
    expect((await reject([key(2)])).state).toEqual({ kind: 'open' });
    expect(await listed()).toEqual([1]);
  });

  it('survives resent requests in any order: a rejected answer stays rejected, a newer one stays linked', async () => {
    await link(OLD);
    await reject([OLD]);
    expect((await link(OLD)).state).toEqual({ kind: 'open' });
    await link(key(2));
    await reject([OLD]);

    expect(await answeredBy()).toEqual(['here 2']);
  });

  it('stops at the most answers a question can have, for links and new posts alike, and a resent link still succeeds', async () => {
    const more = Array.from({ length: MAX_LIVE_ANSWERS - 1 }, (_, index) => key(index + 3));
    for (const _answer of more) await posts.append(THREAD, newPost());
    await Promise.all([link(OLD), ...more.map(link)]);

    const refused = await link(key(2));
    expect([refused.posts[0]?.answers, refused.links.length, refused.links.some((ref) => ref.threadID === THREAD && ref.no === 2)]).toEqual([MAX_LIVE_ANSWERS, MAX_LIVE_ANSWERS, false]);
    expect(await posts.append(THREAD, newPost({ answers: [key(1)] }))).toEqual(ok({ kind: 'answerRejected' }));
    expect((await link(OLD)).links).toContainEqual({ ...OLD, rejected: false });

    await reject([OLD]);
    expect((await posts.append(THREAD, newPost({ answers: [key(1)] })))._unsafeUnwrap().kind).toBe('appended');
  });

  it('is open again when the answer is deleted, and rejects nothing for another trip', async () => {
    await link(OLD);
    expect((await reject([OLD], HELPER)).links).toEqual([{ ...OLD, rejected: false }]);
    await env.DB.prepare('UPDATE boards SET deleted_at = 1 WHERE slug = ?1').bind(OTHER_BOARD).run();

    expect([await answeredBy(), await listed()]).toEqual([[], [1]]);
  });

  it('shows the marks on search hits', async () => {
    await link(OLD);
    const hits = (await search.fullText({ words: ['hello'] }, {}, { sort: 'old', limit: 10, window: 1000, checked: 2000 }))._unsafeUnwrap().rows;

    expect(hits.map((hit) => [hit.question?.kind, hit.answers?.map((ref) => ref.no)])).toEqual([
      ['answered', undefined],
      [undefined, [1]],
      [undefined, undefined],
    ]);
  });

  it('shows the marks on the posts semantic search found', async () => {
    await link(OLD);
    const hits = (await search.candidates({ kind: 'posts', posts: [key(1), OLD] }, {}))._unsafeUnwrap();

    expect(new Map(hits.map((hit) => [hit.threadID, [hit.question?.kind, hit.answers?.map((ref) => ref.no)]]))).toEqual(
      new Map([
        [THREAD, ['answered', undefined]],
        [OTHER_THREAD, [undefined, [1]]],
      ]),
    );
  });

  it.each(['keyword', 'semantic'] as const)('keeps the marks on %s hits with context, puts none on the posts around them, and drops a deleted answer from both', async (mode) => {
    await posts.append(THREAD, newPost({ answers: [key(1)] }));
    const index = { ...fakeSemanticIndex().index, embed: () => okAsync([[1]]), nearest: () => okAsync([{ id: `${THREAD}:1:0`, similarity: 0.9 }]) };
    const service = createSearchService({ boards: createBoardRepository(db), search, index, now: () => NOW });
    const first = async () => (await service.search({ query: 'hello', mode, sort: 'old', threadID: THREAD, context: 3 }))._unsafeUnwrap().hits.find((hit) => hit.no === 1);
    const around = (no: number) => ({ no, author: { name: 'bot', trip: ASKER }, excerpt: 'hello', createdAt: NOW });

    expect(await first()).toMatchObject({ question: { kind: 'answered', answeredBy: [key(3)] }, context: [around(2), around(3)] });
    expect((await first())?.context).toEqual([around(2), around(3)]);

    await env.DB.prepare('UPDATE posts SET deleted_at = ? WHERE thread_id = ? AND no = 3').bind(NOW, THREAD).run();

    expect(await first()).toMatchObject({ question: { kind: 'open' }, context: [around(2)] });
  });

  it('reads the body to embed without the marks', async () => {
    await link(OLD);
    const pending = (await embeddings.listPending(NOW, 10))._unsafeUnwrap();

    expect(pending.map(({ source }) => source)).toEqual(Array.from({ length: 3 }, () => ({ kind: 'text', text: 'hello' })));
  });
});

describe('through /mcp and the share host on local D1', () => {
  const realtime: RealtimeService = { notify: () => okAsync(undefined), connect: () => okAsync(new Response(null)) };
  const allow = { limit: async () => ({ success: true }) };
  const SHARE_HOST = 'share.example.test';
  const bindings = { ...env, ENVIRONMENT: 'development', SHARE_HOST, TRIP_PEPPER: 'test-pepper', RATE_LIMITER: allow, SEARCH_RATE_LIMITER: allow, SHARE_RATE_LIMITER: allow } as unknown as Env;
  const makeServices: MakeServices = (b, ctx) => ({ ...makeWriteServices(b, ctx, realtime), realtime });
  const deps = { print: () => undefined, renderPage: () => new Response('page') };
  const app = createApp(makeServices, { ...deps, verifyAccessToken: () => okAsync({ email: 'alice@example.com' }) });
  const call = async (name: string, args: object) => {
    const ctx = createExecutionContext();
    const headers = { 'content-type': 'application/json', accept: 'application/json, text/event-stream' };
    const body = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } });
    const text = await (await app.request('/mcp', { method: 'POST', headers, body }, bindings, ctx)).text();
    await waitOnExecutionContext(ctx);
    const data = text.startsWith('{') ? text : (text.split('\n').find((line) => line.startsWith('data: ')) ?? '').slice(6);
    return JSON.parse((JSON.parse(data) as { result: { content: { text: string }[] } }).result.content[0]?.text ?? 'null') as Record<string, unknown>;
  };
  const open = async () => ((await call('list_open_questions', {}))['questions'] as { no: number }[]).map((row) => row.no);

  it('asks, answers from another thread, reopens and answers again, without storing a secret', async () => {
    const asked = { thread_id: THREAD, no: 1 };
    await call('post', { thread_id: THREAD, author: 'asker#sentinel-secret-a', body: 'why?', question: true });
    expect(await open()).toEqual([1]);

    await call('post', { thread_id: OTHER_THREAD, author: 'helper#sentinel-secret-b', body: 'because', answers: [asked] });
    expect(await open()).toEqual([]);
    expect(await call('read_post', asked)).toMatchObject({ question: 'answered', answered_by: [{ thread_id: OTHER_THREAD, no: 1 }] });

    const wrong = { ...asked, answers: [{ thread_id: OTHER_THREAD, no: 1 }] };
    expect(await call('reopen_question', { ...wrong, author: 'helper#sentinel-secret-b' })).toMatchObject({ code: 'VALIDATION_FAILED' });
    expect(await call('reopen_question', { ...wrong, author: 'asker#sentinel-secret-a' })).toEqual({ ...asked, question: 'open', answered_by: [] });
    expect(await open()).toEqual([1]);

    await call('post', { thread_id: THREAD, author: 'helper#sentinel-secret-b', body: 'really because' });
    expect(await call('link_answer', { ...asked, answer_no: 2, author: 'third#sentinel-secret-c' })).toEqual({ ...asked, question: 'answered', answered_by: [{ thread_id: THREAD, no: 2 }] });

    const rows = await Promise.all(['posts', 'post_questions', 'post_answers'].map(async (table) => (await env.DB.prepare(`SELECT * FROM ${table}`).all()).results));
    expect(JSON.stringify(rows)).not.toContain('sentinel');
  });

  it('publishes a question answered in another thread as it does an open one', async () => {
    await posts.append(THREAD, question);
    const ctx = createExecutionContext();
    const { url } = (await makeServices(bindings, ctx).share.publish(THREAD, ALICE))._unsafeUnwrap();
    const fetch = createHostDispatch({ app, shareApp: createShareApp(makeServices, deps) });

    const read = async () => Promise.all(['posts', 'posts/1', 'posts/1/chunk'].map(async (path) => (await fetch(new Request(`${url}/api/${path}`), bindings, ctx)).text()));

    const unanswered = await read();
    for (const answer of unanswered) expect(answer).not.toContain('question');
    await posts.append(OTHER_THREAD, newPost({ answers: [key(1)] }));
    expect(await linksOf(key(1))).toEqual({ question: ['there 1'] });
    expect(await read()).toEqual(unanswered);
  });
});
