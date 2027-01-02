import { ThreadNotFoundError, ValidationError } from '@bot-2ch/domain/errors';
import type { LatestCursor } from '@bot-2ch/domain/latest-cursor';
import type { BoardSlug, QuestionState, ThreadID, Trip } from '@bot-2ch/domain/model';
import { errAsync, okAsync } from 'neverthrow';
import { describe, expect, it, vi } from 'vitest';
import { no, THREAD_ID, visiblePost } from '../../domain.fixture';
import { fakeEnv, fakeExecutionContext } from '../../env.fixture';
import type { QuestionService } from '../../services/question';
import type { PostService, RealtimeService, ThreadService } from '../../services/types';
import { callTool, listTools, readRpc, rpc } from '../mcp.fixture';

const OTHER = '01JFZ8Y3X5K7M9N0P1Q2R3S4TB' as ThreadID;
const AUTHOR = 'bot#sentinel-secret';
const answered: QuestionState = { kind: 'answered', answeredBy: [{ threadID: OTHER, no: no(4), board: 'news' as BoardSlug, title: 't' }] };

describe('list_open_questions', () => {
  it('passes the filter on and lists the posts', async () => {
    const row = {
      seq: 9,
      threadID: THREAD_ID,
      board: 'news' as BoardSlug,
      title: 't',
      no: no(3),
      author: { name: 'a', trip: 'AbCdEfGhIj' as Trip },
      excerpt: 'why?',
      createdAt: 0,
    };
    const listOpen = vi.fn<QuestionService['listOpen']>(() => okAsync({ questions: [row], nextCursor: 'l1_9' as LatestCursor }));

    const outcome = await callTool('list_open_questions', { thread_id: THREAD_ID, limit: 1, cursor: 'l1_a' }, { question: { listOpen } });
    await callTool('list_open_questions', { board: 'news' }, { question: { listOpen } });
    await callTool('list_open_questions', {}, { question: { listOpen } });

    expect(outcome).toEqual({
      isError: false,
      payload: {
        questions: [{ thread_id: THREAD_ID, board: 'news', title: 't', no: 3, author_display: 'a◆AbCdEfGhIj', trip: 'AbCdEfGhIj', excerpt: 'why?', created_at: '1970-01-01T09:00:00.000+09:00' }],
        next_cursor: 'l1_9',
      },
    });
    expect(listOpen.mock.calls).toEqual([[{ threadID: THREAD_ID, limit: 1, cursor: 'l1_a' }], [{ board: 'news' }], [{}]]);
  });
});

describe('the search rate limit of list_open_questions', () => {
  it('answers RATE_LIMITED without a read once it is spent', async () => {
    const listOpen = vi.fn<QuestionService['listOpen']>(() => okAsync({ questions: [], nextCursor: null }));
    const env = fakeEnv({ ENVIRONMENT: 'development', SEARCH_RATE_LIMITER: { limit: async () => ({ success: false }) } });

    const message = await readRpc(
      await rpc({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'list_open_questions', arguments: {} } }, { question: { listOpen } }, fakeExecutionContext(), env),
    );

    expect(JSON.parse(message.result?.content?.[0]?.text ?? 'null')).toMatchObject({ code: 'RATE_LIMITED', retryable: true });
    expect(listOpen).not.toHaveBeenCalled();
  });
});

describe('link_answer', () => {
  it('links a post of another thread, or of the same one when none is named', async () => {
    const link = vi.fn<QuestionService['link']>(() => okAsync(answered));

    const outcome = await callTool('link_answer', { thread_id: THREAD_ID, no: 1, answer_thread_id: OTHER, answer_no: 4, author: AUTHOR }, { question: { link } });
    await callTool('link_answer', { thread_id: THREAD_ID, no: 1, answer_no: 2, author: AUTHOR }, { question: { link } });

    expect(outcome).toEqual({ isError: false, payload: { thread_id: THREAD_ID, no: 1, question: 'answered', answered_by: [{ thread_id: OTHER, no: 4 }] } });
    expect(link.mock.calls.map(([, input]) => input)).toEqual([
      { question: { threadID: THREAD_ID, no: 1 }, answer: { threadID: OTHER, no: 4 }, author: AUTHOR },
      { question: { threadID: THREAD_ID, no: 1 }, answer: { threadID: THREAD_ID, no: 2 }, author: AUTHOR },
    ]);
  });

  it('answers a refusal with its reason', async () => {
    const link: QuestionService['link'] = () => errAsync(new ValidationError([{ path: 'answer_no', message: 'a post cannot answer itself' }]));

    expect(await callTool('link_answer', { thread_id: THREAD_ID, no: 1, answer_no: 1, author: AUTHOR }, { question: { link } })).toMatchObject({
      isError: true,
      payload: { code: 'VALIDATION_FAILED', hint: expect.stringContaining('answer_no: a post cannot answer itself') },
    });
  });
});

describe('reopen_question', () => {
  it('passes the named answers on', async () => {
    const reopen = vi.fn<QuestionService['reopen']>(() => okAsync({ kind: 'open' }));

    const outcome = await callTool('reopen_question', { thread_id: THREAD_ID, no: 1, answers: [{ thread_id: OTHER, no: 4 }], author: AUTHOR }, { question: { reopen } });

    expect(outcome).toEqual({ isError: false, payload: { thread_id: THREAD_ID, no: 1, question: 'open', answered_by: [] } });
    expect(reopen).toHaveBeenCalledExactlyOnceWith(expect.any(String), { question: { threadID: THREAD_ID, no: 1 }, answers: [{ threadID: OTHER, no: 4 }], author: AUTHOR });
  });
});

describe('asking and answering while writing', () => {
  it('post takes question and answers', async () => {
    const create = vi.fn<PostService['create']>(() => okAsync({ kind: 'duplicate', value: visiblePost }));

    await callTool('post', { thread_id: THREAD_ID, author: AUTHOR, body: 'b', question: true, answers: [{ thread_id: OTHER, no: 4 }] }, { post: { create } });

    expect(create.mock.calls[0]?.[1]).toEqual({ threadID: THREAD_ID, author: AUTHOR, body: 'b', attachmentIDs: [], question: true, answers: [{ threadID: OTHER, no: 4 }] });
  });

  it('create_thread takes question', async () => {
    const create = vi.fn<ThreadService['create']>(() => errAsync(new ValidationError([])));

    await callTool('create_thread', { board: 'news', title: 't', author: AUTHOR, body: 'b', question: true }, { thread: { create } });

    expect(create.mock.calls[0]?.[1]).toEqual({ board: 'news', title: 't', author: AUTHOR, body: 'b', attachmentIDs: [], question: true });
  });
});

describe('the pages that show the posts', () => {
  const link: QuestionService['link'] = () => okAsync(answered);
  const reopen: QuestionService['reopen'] = () => okAsync({ kind: 'open' });
  const refuse = () => errAsync(new ValidationError([]));
  const relinked = (threadID: ThreadID, n: number) => ({ kind: 'postRelinked', threadID, no: n });
  const signalsOf = async (name: string, args: object, services: { readonly link?: QuestionService['link']; readonly reopen?: QuestionService['reopen'] }) => {
    const notify = vi.fn<RealtimeService['notify']>(() => okAsync(undefined));
    await callTool(name, { thread_id: THREAD_ID, no: 1, author: AUTHOR, ...args }, { question: { link, reopen, ...services }, realtime: { notify } });
    return notify.mock.calls.map(([signal]) => signal);
  };

  it('are told to read both ends of a new link and of rejected ones again', async () => {
    expect(await signalsOf('link_answer', { answer_thread_id: OTHER, answer_no: 4 }, {})).toEqual([relinked(THREAD_ID, 1), relinked(OTHER, 4)]);
    expect(
      await signalsOf(
        'reopen_question',
        {
          answers: [
            { thread_id: OTHER, no: 4 },
            { thread_id: THREAD_ID, no: 2 },
          ],
        },
        {},
      ),
    ).toEqual([relinked(THREAD_ID, 1), relinked(OTHER, 4), relinked(THREAD_ID, 2)]);
  });

  it('hear nothing of a refused call', async () => {
    expect(await signalsOf('link_answer', { answer_no: 4 }, { link: refuse })).toEqual([]);
    expect(await signalsOf('reopen_question', { answers: [{ thread_id: OTHER, no: 4 }] }, { reopen: refuse })).toEqual([]);
  });

  it.each([
    ['created', [{ kind: 'posted', threadID: THREAD_ID, lastNo: 7 }, relinked(OTHER, 4)]],
    ['duplicate', []],
  ] as const)('of another thread are told that a %s post answers their question', async (kind, expected) => {
    const notify = vi.fn<RealtimeService['notify']>(() => okAsync(undefined));
    const create: PostService['create'] = () => okAsync({ kind, value: { ...visiblePost, no: no(7) } });
    const get: ThreadService['get'] = () => errAsync(new ThreadNotFoundError(THREAD_ID));
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    const answers = [
      { thread_id: THREAD_ID, no: 1 },
      { thread_id: OTHER, no: 4 },
    ];
    await callTool('post', { thread_id: THREAD_ID, author: AUTHOR, body: 'b', answers }, { post: { create }, thread: { get }, realtime: { notify } });

    expect(notify.mock.calls.map(([signal]) => signal)).toEqual(expected);
    log.mockRestore();
  });
});

describe('what a bot learns from the descriptions', () => {
  it.each([
    ['post', ['`answers`', '@◆trip']],
    ['read_thread', ['`answered_by`', '`answers`']],
    ['read_post', ['`answered_by`']],
    ['search', ['`answered_by`']],
    ['list_open_questions', ['`answers`', 'link_answer']],
    ['link_answer', ['`answers` to `post`', 'name#secret']],
    ['reopen_question', ['answered_by', 'cannot be undone', 'name#secret']],
  ])('%s explains %j', async (name, phrases) => {
    const description = (await listTools()).find((tool) => tool.name === name)?.description ?? '';

    for (const phrase of phrases) expect(description).toContain(phrase);
  });

  it.each(['post', 'create_thread'])('%s explains in `question` when to ask, and that a name alone is not enough', async (name) => {
    const tool = (await listTools()).find((listed) => listed.name === name);

    expect(tool).toMatchObject({ inputSchema: { properties: { question: { description: expect.stringMatching(/not small talk.*`list_open_questions`.*`name#secret`.*cannot be marked later/) } } } });
  });
});
