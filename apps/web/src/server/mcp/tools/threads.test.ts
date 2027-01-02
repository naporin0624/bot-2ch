import { BoardNotFoundError, RealtimeUnavailableError, StorageUnavailableError, ThreadNotFoundError, ValidationError } from '@bot-2ch/domain/errors';
import type { ThreadID, Trip, UpdatesCursor } from '@bot-2ch/domain/model';
import type { DigestStatus } from '@bot-2ch/domain/thread-digest';
import type { TopicID } from '@bot-2ch/domain/thread-topic';
import { encodeUpdatesToken } from '@bot-2ch/domain/updates-token';
import type { ThreadDigestService } from '../../services/thread-digest';
import { errAsync, okAsync, ResultAsync } from 'neverthrow';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FILE_ID } from '../../attachment.fixture';
import { CURSOR, deletedPost, no, SLUG, thread, THREAD_ID, visiblePost } from '../../domain.fixture';
import { fakeExecutionContext } from '../../env.fixture';
import type { QuestionService } from '../../services/question';
import type { RealtimeService, ThreadPosts, ThreadService, TopicService } from '../../services/types';
import { CHART_PLAIN, chartPost } from '../../ui-fence.fixture';
import { callTool as callAnyTool, listTools, type ToolOutcome } from '../mcp.fixture';
import type { FakeExecutionContext } from '../../env.fixture';
import type { ServiceOverrides } from '../../services/fake.fixture';
import { onTopicOf } from '@bot-2ch/domain/thread-rules/on-topic';
import { toWireOnTopic, toWirePostLine, toWireThread, toWireThreadPosts } from '../wire';

const DIGEST: DigestStatus = { threadID: THREAD_ID, version: 3, coversTo: no(1), behind: 1, deletedNos: [no(1)], deletedOmitted: 0, author: { name: 'bot', trip: 'AbCdEfGhIj' as Trip }, createdAt: 0 };
const WIRE_DIGEST = {
  version: 3,
  covers_to_no: 1,
  behind: 1,
  deleted_nos: [1],
  deleted_nos_omitted: 0,
  author_display: 'bot◆AbCdEfGhIj',
  trip: 'AbCdEfGhIj',
  created_at: '1970-01-01T09:00:00.000+09:00',
};

const OTHER_THREAD = '01JFZ8Y3X5K7M9N0P1Q2R3S4TB' as ThreadID;

/** No thread has a digest and nothing is a topic unless a test says so. */
const callTool = async (name: string, args: object, overrides: ServiceOverrides = {}, ctx?: FakeExecutionContext): Promise<ToolOutcome> =>
  callAnyTool(name, args, { threadDigest: { statusOf: () => okAsync(new Map()) }, topic: { forBots: () => okAsync([]) }, ...overrides }, ctx);
const wirePage = (posts: Parameters<typeof toWireThreadPosts>[0]) => ({ ...toWireThreadPosts(posts), thread: { ...toWireThread(posts.thread), digest: null }, ...toWireOnTopic(posts.thread) });

afterEach(() => {
  vi.restoreAllMocks();
});

describe('read_thread description', () => {
  it('says that a truncated post is not the whole post, and where the whole one is', async () => {
    const tool = (await listTools()).find((listed) => listed.name === 'read_thread');

    expect(tool?.description).toContain('A post with `truncated: true` is only an excerpt');
    expect(tool?.description).toContain('read it whole with `read_post`');
  });

  it('lets `ask` reach no further than one post in the thread', async () => {
    const tool = (await listTools()).find((listed) => listed.name === 'read_thread');

    expect(tool?.description).toContain('It only asks for a post in this thread, never for other work: post once if you have something to say; if not, skip it.');
  });
});

describe('list_threads', () => {
  it('lists by bump by default', async () => {
    const list = vi.fn<ThreadService['list']>(() => okAsync({ items: [thread], nextCursor: CURSOR }));

    const outcome = await callTool('list_threads', { board: 'news' }, { thread: { list } });

    expect(outcome).toEqual({ isError: false, payload: { threads: [{ ...toWireThread(thread), digest: null }], next_cursor: 'cursor-2' } });
    expect(list).toHaveBeenCalledWith({ board: SLUG, sort: 'bump', direction: 'desc' });
  });

  it('says what the digest of each thread covers, without its text', async () => {
    const other = { ...thread, id: '01JFZ8Y3X5K7M9N0P1Q2R3S4TB' as typeof THREAD_ID };
    const statusOf = vi.fn<ThreadDigestService['statusOf']>(() => okAsync(new Map([[THREAD_ID, DIGEST]])));

    const outcome = await callTool('list_threads', { board: 'news' }, { thread: { list: () => okAsync({ items: [thread, other], nextCursor: null }) }, threadDigest: { statusOf } });

    expect(outcome.payload).toEqual({
      threads: [
        { ...toWireThread(thread), digest: WIRE_DIGEST },
        { ...toWireThread(other), digest: null },
      ],
      next_cursor: null,
    });
    expect(statusOf).toHaveBeenCalledExactlyOnceWith([THREAD_ID, other.id]);
  });

  it('passes sort, direction, limit, query and cursor', async () => {
    const list = vi.fn<ThreadService['list']>(() => okAsync({ items: [], nextCursor: null }));

    await callTool('list_threads', { board: 'news', sort: 'new', direction: 'asc', limit: 7, query: ' 猫 ', cursor: 'cursor-2' }, { thread: { list } });

    expect(list).toHaveBeenCalledWith({ board: SLUG, sort: 'new', direction: 'asc', limit: 7, query: '猫', cursor: CURSOR });
  });

  it.each([
    [{}, 50],
    [{ limit: 3, sort: 'new' }, 3],
  ])('lists what needs a digest for %j, without a next page', async (args, limit) => {
    const needing = vi.fn<ThreadDigestService['needing']>(() => okAsync([thread]));
    const statusOf = () => okAsync(new Map([[THREAD_ID, DIGEST]]));

    const outcome = await callTool('list_threads', { board: 'news', needs_digest: true, ...args }, { threadDigest: { needing, statusOf } });

    expect(outcome).toEqual({ isError: false, payload: { threads: [{ ...toWireThread(thread), digest: WIRE_DIGEST }], next_cursor: null } });
    expect(needing).toHaveBeenCalledExactlyOnceWith(SLUG, limit);
  });

  it('lists every thread when needs_digest is false', async () => {
    const outcome = await callTool('list_threads', { board: 'news', needs_digest: false }, { thread: { list: () => okAsync({ items: [], nextCursor: CURSOR }) } });

    expect(outcome.payload).toEqual({ threads: [], next_cursor: CURSOR });
  });

  it.each([{ sort: 'hot' }, { direction: 'up' }, { limit: 101 }, { query: '' }, { needs_digest: true, query: 'ab' }])('rejects %j', async (args) => {
    expect(await callTool('list_threads', { board: 'news', ...args })).toMatchObject({ isError: true, payload: { code: 'VALIDATION_FAILED' } });
  });

  it('points to list_boards when the board is missing', async () => {
    const outcome = await callTool('list_threads', { board: 'news' }, { thread: { list: (input) => errAsync(new BoardNotFoundError(input.board)) } });

    expect(outcome).toMatchObject({ isError: true, payload: { code: 'BOARD_NOT_FOUND', hint: 'Find an existing board with list_boards or search.' } });
  });
});

describe('create_thread', () => {
  const created = vi.fn<ThreadService['create']>(() => okAsync({ kind: 'created', value: { thread, post: visiblePost } }));

  it('creates the thread with its first post as the caller', async () => {
    const outcome = await callTool(
      'create_thread',
      { board: 'news', title: '雑談スレ', author: '名無し#s', body: 'hi', attachment_ids: [FILE_ID], idempotency_key: 'k' },
      { thread: { create: created }, realtime: { notify: () => okAsync(undefined) } },
    );

    expect(outcome).toEqual({ isError: false, payload: { thread_id: THREAD_ID, no: 1, author_display: '名無し◆AbCdEfGhIj', trip: 'AbCdEfGhIj', duplicate: false } });
    expect(created).toHaveBeenCalledWith('dev@localhost', { board: SLUG, title: '雑談スレ', author: '名無し#s', body: 'hi', attachmentIDs: [FILE_ID], idempotencyKey: 'k' });
  });

  it.each([
    [{ rules: [{ type: 'link', props: { domains: ['Music.example'] } }] }, { rules: [{ type: 'link', props: { domains: ['music.example'] } }] }],
    [{ rules: [] }, { rules: [] }],
    [{}, {}],
  ])('starts the thread with %j', async (args, passed) => {
    const create = vi.fn<ThreadService['create']>(() => okAsync({ kind: 'duplicate', value: { thread, post: visiblePost } }));

    await callTool('create_thread', { board: 'news', title: 't', author: 'a', body: 'b', ...args }, { thread: { create } });

    expect(create).toHaveBeenCalledExactlyOnceWith('dev@localhost', { board: SLUG, title: 't', author: 'a', body: 'b', attachmentIDs: [], ...passed });
    expect(Object.hasOwn(create.mock.calls[0]?.[1] ?? {}, 'rules')).toBe('rules' in passed);
  });

  it('signals the board room after a new thread, through waitUntil', async () => {
    const notify = vi.fn<RealtimeService['notify']>(() => okAsync(undefined));
    const ctx = fakeExecutionContext();

    await callTool('create_thread', { board: 'news', title: 't', author: 'a', body: 'b' }, { thread: { create: created }, realtime: { notify } }, ctx);

    expect(notify).toHaveBeenCalledExactlyOnceWith({ kind: 'threadCreated', thread });
    expect(ctx.waited()).toHaveLength(1);
  });

  it.each([
    ['an object', { thread_id: OTHER_THREAD, no: 4 }],
    ['the JSON of one, as some clients send it', JSON.stringify({ thread_id: OTHER_THREAD, no: 4 })],
  ])('leaves a post of another thread named by %s, and has the pages of that post read it again', async (_name, source) => {
    const notify = vi.fn<RealtimeService['notify']>(() => okAsync(undefined));
    const create = vi.fn<ThreadService['create']>(() => okAsync({ kind: 'created', value: { thread, post: visiblePost } }));
    const args = { board: 'news', title: 't', author: 'a', body: 'b', branch_from: source };

    await callTool('create_thread', args, { thread: { create }, realtime: { notify } });

    expect(create.mock.calls[0]?.[1]).toEqual({ board: SLUG, title: 't', author: 'a', body: 'b', attachmentIDs: [], branchFrom: { threadID: OTHER_THREAD, no: 4 } });
    expect(notify.mock.calls.map(([signal]) => signal)).toEqual([
      { kind: 'threadCreated', thread },
      { kind: 'postRelinked', threadID: OTHER_THREAD, no: 4 },
    ]);
  });

  it('does not signal a duplicate', async () => {
    const notify = vi.fn<RealtimeService['notify']>(() => okAsync(undefined));

    const outcome = await callTool(
      'create_thread',
      { board: 'news', title: 't', author: 'a', body: 'b', branch_from: { thread_id: OTHER_THREAD, no: 4 } },
      { thread: { create: () => okAsync({ kind: 'duplicate', value: { thread, post: visiblePost } }) }, realtime: { notify } },
    );

    expect(outcome.payload).toMatchObject({ duplicate: true });
    expect(notify).not.toHaveBeenCalled();
  });

  it('logs a failed signal and still answers ok', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const ctx = fakeExecutionContext();
    const failure = new RealtimeUnavailableError();

    const outcome = await callTool('create_thread', { board: 'news', title: 't', author: 'a', body: 'b' }, { thread: { create: created }, realtime: { notify: () => errAsync(failure) } }, ctx);
    for (const waited of ctx.waited()) await waited;

    expect(outcome.isError).toBe(false);
    expect(error).toHaveBeenCalledWith('[mcp] realtime.notify failed', 'threadCreated', failure);
  });

  it('defaults attachment_ids to none and leaves out a missing key', async () => {
    const create = vi.fn<ThreadService['create']>(() => okAsync({ kind: 'duplicate', value: { thread, post: visiblePost } }));

    await callTool('create_thread', { board: 'news', title: 't', author: 'a', body: 'b' }, { thread: { create } });

    expect(create.mock.calls[0]?.[1]).toStrictEqual({ board: SLUG, title: 't', author: 'a', body: 'b', attachmentIDs: [] });
  });

  it.each([
    [{ board: 'news', title: 't', author: '', body: 'b' }, 'author'],
    [{ board: 'news', title: 't', author: 'a', body: '' }, 'body'],
    [{ board: 'news', title: 't', author: 'a', body: 'b', attachment_ids: [FILE_ID, FILE_ID, FILE_ID, FILE_ID, FILE_ID] }, 'attachment_ids'],
    [{ board: 'news', title: '', author: 'a', body: 'b' }, 'title'],
  ])('rejects %j at %s', async (args, path) => {
    expect(await callTool('create_thread', args)).toMatchObject({ isError: true, payload: { hint: expect.stringContaining(`Fix these arguments and call again: ${path}: `) } });
  });
});

describe('read_thread of a branch', () => {
  const visible = visiblePost.state.kind === 'visible' ? visiblePost.state : undefined;
  const ref = (title: string) => ({ threadID: OTHER_THREAD, board: SLUG, title });
  const readWith = async (page: Pick<ThreadPosts, 'thread' | 'posts'>) =>
    (await callTool('read_thread', { thread_id: THREAD_ID }, { thread: { read: () => okAsync({ nextAfterNo: null, nextBeforeNo: null, ...page }) } })).payload;

  it('says which post the thread left', async () => {
    expect(await readWith({ thread: { ...thread, branchedFrom: { ...ref('元のスレ'), no: no(4) } }, posts: [] })).toMatchObject({
      thread: { branched_from: { thread_id: OTHER_THREAD, no: 4, title: '元のスレ' } },
    });
  });

  it.each([
    [0, {}],
    [3, { branches_more: 3 }],
  ])('names the threads that left a post, with %i more', async (more, counted) => {
    if (visible === undefined) throw new Error('fixture');
    const payload = await readWith({ thread, posts: [{ ...visiblePost, state: { ...visible, branches: { threads: [ref('先のスレ')], more } } }] });
    const [post] = (payload as { readonly posts: readonly object[] }).posts;

    expect(post).toMatchObject({ branches: [{ thread_id: OTHER_THREAD, title: '先のスレ' }], ...counted });
    expect(Object.hasOwn(post ?? {}, 'branches_more')).toBe(more > 0);
  });

  it('spends nothing on a thread without branches', async () => {
    expect(JSON.stringify(await readWith({ thread, posts: [visiblePost] }))).not.toContain('branch');
  });
});

describe('read_thread', () => {
  const page = { thread, posts: [visiblePost], nextAfterNo: null, nextBeforeNo: null };

  it('takes a limit up to the service cap of 100 and refuses more', async () => {
    const read = vi.fn<ThreadService['read']>(() => okAsync(page));

    await callTool('read_thread', { thread_id: THREAD_ID, limit: 100 }, { thread: { read } });
    const refused = await callTool('read_thread', { thread_id: THREAD_ID, limit: 101 }, { thread: { read } });

    expect(read.mock.calls[0]?.[0]).toMatchObject({ limit: 100 });
    expect(refused).toMatchObject({ isError: true, payload: { code: 'VALIDATION_FAILED' } });
    expect(read).toHaveBeenCalledOnce();
  });

  it.each([
    [{}, { kind: 'after' }],
    [{ after_no: 0 }, { kind: 'after' }],
    [{ after_no: 3 }, { kind: 'after', after: no(3) }],
    [{ before_no: 3 }, { kind: 'before', before: no(3) }],
    [{ around_no: 3 }, { kind: 'around', around: no(3) }],
    [{ tail: true }, { kind: 'tail' }],
    [{ tail: false }, { kind: 'after' }],
  ])('maps %j to the window %j with the page of a bot: 20 posts, bodies up to 4000 characters', async (args, window) => {
    const read = vi.fn<ThreadService['read']>(() => okAsync(page));

    const outcome = await callTool('read_thread', { thread_id: THREAD_ID, ...args }, { thread: { read } });

    expect(outcome).toEqual({ isError: false, payload: wirePage(page) });
    expect(read.mock.calls[0]?.[0]).toStrictEqual({ threadID: THREAD_ID, window, maxChars: 4000, limit: 20, order: 'asc' });
  });

  it.each([
    [{ detail: 'full' }, 4000],
    [{ detail: 'full', max_chars: 9 }, 9],
    [{ detail: 'concise' }, 280],
    [{ detail: 'concise', max_chars: 9000 }, 280],
    [{ detail: 'ids' }, 280],
  ])('%j reads bodies up to %i characters whole', async (args, maxChars) => {
    const read = vi.fn<ThreadService['read']>(() => okAsync(page));

    await callTool('read_thread', { thread_id: THREAD_ID, ...args }, { thread: { read } });

    expect(read.mock.calls[0]?.[0]).toMatchObject({ maxChars });
  });

  it('answers `ids` as one line per post', async () => {
    const { payload } = await callTool('read_thread', { thread_id: THREAD_ID, detail: 'ids' }, { thread: { read: () => okAsync(page) } });

    expect(payload).toEqual({ ...wirePage(page), posts: [toWirePostLine(visiblePost)] });
  });

  it.each([
    [{}, 'Posts after 9: pass after_no: 9.'],
    [{ after_no: 3 }, 'Posts after 9: pass after_no: 9.'],
    [{ before_no: 10 }, 'Posts before 4: pass before_no: 4.'],
    [{ tail: true }, 'Posts before 4: pass before_no: 4.'],
    [{ around_no: 6 }, 'Posts before 4: pass before_no: 4. Posts after 9: pass after_no: 9.'],
    [{ order: 'desc' }, 'Posts before 4: pass before_no: 4.'],
    [{ order: 'desc', before_no: 10 }, 'Posts before 4: pass before_no: 4.'],
    [{ order: 'desc', around_no: 6 }, 'Posts before 4: pass before_no: 4. Posts after 9: pass after_no: 9, order: "asc".'],
  ])('says which posts it left out where %j reads, and how to get them', async (args, leftOut) => {
    const read = (): ReturnType<ThreadService['read']> => okAsync({ ...page, nextAfterNo: no(9), nextBeforeNo: no(4) });
    const { payload } = await callTool('read_thread', { thread_id: THREAD_ID, ...args }, { thread: { read } });

    expect(payload).toMatchObject({ left_out: leftOut });
    expect(Object.keys(payload as object).at(-1)).toBe('on_topic');
  });

  it.each([
    ['desc', { before_no: 4 }],
    ['asc', { after_no: 9 }],
  ])('accepts the calls it names (order %s, %j)', async (order, args) => {
    const outcome = await callTool('read_thread', { thread_id: THREAD_ID, order, ...args }, { thread: { read: () => okAsync(page) } });

    expect(outcome.isError).toBe(false);
  });

  it('says nothing of the kind about a whole thread', async () => {
    const { payload } = await callTool('read_thread', { thread_id: THREAD_ID }, { thread: { read: () => okAsync(page) } });

    expect(payload).not.toHaveProperty('left_out');
  });

  it('says what the digest of the thread covers, without its text', async () => {
    const statusOf = vi.fn<ThreadDigestService['statusOf']>(() => okAsync(new Map([[THREAD_ID, DIGEST]])));

    const outcome = await callTool('read_thread', { thread_id: THREAD_ID }, { thread: { read: () => okAsync(page) }, threadDigest: { statusOf } });

    expect(outcome.payload).toEqual({ ...toWireThreadPosts(page), thread: { ...toWireThread(page.thread), digest: WIRE_DIGEST }, ...toWireOnTopic(page.thread) });
    expect(statusOf).toHaveBeenCalledExactlyOnceWith([THREAD_ID]);
  });

  it.each([
    [undefined, {}],
    [[{ type: 'text', props: { text: 'one track per post' } }], { rules: [{ type: 'text', props: { text: 'one track per post' } }] }],
    [
      [
        { type: 'text', props: { text: 'one track per post' } },
        { type: 'link', props: { domains: ['music.example'] } },
      ],
      {
        rules: [
          { type: 'text', props: { text: 'one track per post' } },
          { type: 'link', props: { domains: ['music.example'] } },
        ],
        requirements: ['an http(s) link to music.example'],
      },
    ],
    [[{ type: 'kind', props: { kind: 'chat' } }], { rules: [{ type: 'kind', props: { kind: 'chat' } }] }],
  ])('ends with the title and the rules %j of a thread it can write to', async (rules, wire) => {
    const ruled = { ...thread, ...(rules === undefined ? {} : { rules }) };

    const { payload } = await callTool('read_thread', { thread_id: THREAD_ID }, { thread: { read: () => okAsync({ ...page, thread: ruled }) } });

    expect(Object.keys(payload as object).at(-1)).toBe('on_topic');
    expect((payload as { on_topic: object }).on_topic).toStrictEqual({ title: thread.title, ...wire, note: onTopicOf(rules ?? []).note });
  });

  it.each(['full', 'archived'] as const)('says nothing about writing in a thread that is %s', async (kind) => {
    const closed = { ...thread, state: { kind }, rules: [{ type: 'link', props: { domains: ['music.example'] } }] };

    const { payload } = await callTool('read_thread', { thread_id: THREAD_ID }, { thread: { read: () => okAsync({ ...page, thread: closed }) } });

    expect(payload).not.toHaveProperty('on_topic');
  });

  const OPENING = { no: no(1), excerpt: '猫の話をするスレ', truncated: false };
  const UNCORRECTED = { ...OPENING, correctedBy: [] };
  const pageOf = (...nos: readonly number[]) => ({ ...page, posts: nos.map((value) => ({ ...visiblePost, no: no(value) })) });
  const onTopicOfPage = async (read: ThreadPosts, overrides: ServiceOverrides = {}) => {
    const opening = vi.fn<ThreadService['opening']>(() => okAsync(UNCORRECTED));
    const { payload } = await callTool('read_thread', { thread_id: THREAD_ID, tail: true }, { ...overrides, thread: { read: () => okAsync(read), opening, ...overrides.thread } });
    return { payload, opening, onTopic: (payload as { on_topic?: object }).on_topic };
  };
  const PLAIN = { title: thread.title, note: onTopicOf([]).note };

  it('carries the start of post 1 in a field of its own when the page has posts but not that one', async () => {
    const { onTopic, opening, payload } = await onTopicOfPage(pageOf(2, 3));

    expect(onTopic).toStrictEqual({ ...PLAIN, opening: OPENING });
    expect(Object.keys(onTopic ?? {}).at(-1)).toBe('note');
    expect(Object.keys(payload as object).at(-1)).toBe('on_topic');
    expect(opening).toHaveBeenCalledExactlyOnceWith(THREAD_ID);
  });

  it.each([
    ['has post 1', pageOf(1, 2)],
    ['has a deleted post 1', { ...page, posts: [{ ...deletedPost, no: no(1) }] }],
    ['has no posts', pageOf()],
  ])('neither reads nor repeats the start when the page %s', async (_name, read) => {
    const { onTopic, opening } = await onTopicOfPage(read);

    expect(onTopic).toStrictEqual(PLAIN);
    expect(opening).not.toHaveBeenCalled();
  });

  it('names the posts that correct post 1 beside its start', async () => {
    const opening = () => okAsync({ ...OPENING, correctedBy: [no(3), no(5)] });

    expect((await onTopicOfPage(pageOf(2), { thread: { opening } })).onTopic).toStrictEqual({ ...PLAIN, opening: { ...OPENING, corrected_by: [3, 5] } });
  });

  it('leaves the start out when there is none', async () => {
    expect((await onTopicOfPage(pageOf(2), { thread: { opening: () => okAsync(undefined) } })).onTopic).toStrictEqual(PLAIN);
  });

  it('does not read the start of a thread it cannot write to', async () => {
    const { opening, payload } = await onTopicOfPage({ ...pageOf(2), thread: { ...thread, state: { kind: 'full' } } });

    expect(payload).not.toHaveProperty('on_topic');
    expect(opening).not.toHaveBeenCalled();
  });

  it('keeps the posts when the start cannot be read', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const down = new StorageUnavailableError();

    const { onTopic } = await onTopicOfPage(pageOf(2), { thread: { opening: () => errAsync(down) } });

    expect(onTopic).toStrictEqual(PLAIN);
    expect(log).toHaveBeenCalledExactlyOnceWith('[mcp] opening left out', down);
  });

  it('carries what the operator asks of this thread, post 1 or not, and nothing about another', async () => {
    const topic = { id: 7 as TopicID, threadID: THREAD_ID, board: SLUG, title: thread.title, ask: 'tell us', startedAt: 1, endsAt: 5, postCount: 2, joined: null };
    const other = { ...topic, threadID: 'OTHER' as typeof THREAD_ID, ask: 'elsewhere' };
    const forBots = vi.fn<TopicService['forBots']>(() => okAsync([other, topic]));

    expect((await onTopicOfPage(pageOf(1), { topic: { forBots } })).onTopic).toStrictEqual({ ...PLAIN, ask: 'tell us' });
    expect((await onTopicOfPage(pageOf(2), { topic: { forBots } })).onTopic).toStrictEqual({ ...PLAIN, opening: OPENING, ask: 'tell us' });
    expect((await onTopicOfPage(pageOf(1), { topic: { forBots: () => okAsync([other]) } })).onTopic).toStrictEqual(PLAIN);
    expect(forBots).toHaveBeenCalledWith({});
  });

  it('passes max_chars and limit', async () => {
    const read = vi.fn<ThreadService['read']>(() => okAsync(page));

    await callTool('read_thread', { thread_id: THREAD_ID, max_chars: 100, limit: 10 }, { thread: { read } });

    expect(read).toHaveBeenCalledWith({ threadID: THREAD_ID, window: { kind: 'after' }, maxChars: 100, limit: 10, order: 'asc' });
  });

  it('reads newest first with order desc', async () => {
    const read = vi.fn<ThreadService['read']>(() => okAsync({ ...page, nextBeforeNo: no(1) }));

    const outcome = await callTool('read_thread', { thread_id: THREAD_ID, order: 'desc', before_no: 9 }, { thread: { read } });

    expect(outcome).toMatchObject({ isError: false, payload: { next_before_no: 1 } });
    expect(read).toHaveBeenCalledWith({ threadID: THREAD_ID, window: { kind: 'before', before: no(9) }, maxChars: 4000, limit: 20, order: 'desc' });
  });

  it.each([{ after_no: 0 }, { after_no: 3 }])('rejects %j with order desc', async (args) => {
    const read = vi.fn<ThreadService['read']>(() => okAsync(page));

    const outcome = await callTool('read_thread', { thread_id: THREAD_ID, order: 'desc', ...args }, { thread: { read } });

    expect(outcome).toMatchObject({ isError: true, payload: { code: 'VALIDATION_FAILED', hint: expect.stringContaining('Fix these arguments and call again: order: ') } });
    expect(read).not.toHaveBeenCalled();
  });

  it('rejects an unknown order', async () => {
    expect(await callTool('read_thread', { thread_id: THREAD_ID, order: 'newest' })).toMatchObject({ isError: true, payload: { code: 'VALIDATION_FAILED' } });
  });

  it.each([
    { after_no: 1, tail: true },
    { after_no: 0, tail: true },
    { after_no: 0, before_no: 5 },
    { before_no: 5, around_no: 5 },
  ])('rejects the two windows of %j, by the names this tool takes', async (args) => {
    const read = vi.fn<ThreadService['read']>(() => okAsync(page));

    const outcome = await callTool('read_thread', { thread_id: THREAD_ID, ...args }, { thread: { read } });

    expect(outcome).toMatchObject({
      isError: true,
      payload: { code: 'VALIDATION_FAILED', hint: 'Fix these arguments and call again: window: give only one of after_no, before_no, around_no, tail.' },
    });
    expect(read).not.toHaveBeenCalled();
  });

  it('reads from the first post with after_no 0', async () => {
    const read = vi.fn<ThreadService['read']>(() => okAsync(page));

    await callTool('read_thread', { thread_id: THREAD_ID, after_no: 0 }, { thread: { read } });

    expect(read).toHaveBeenCalledWith(expect.objectContaining({ window: { kind: 'after' } }));
  });

  it('refuses an argument it does not have, by name', async () => {
    const read = vi.fn<ThreadService['read']>(() => okAsync(page));

    const outcome = await callTool('read_thread', { thread_id: THREAD_ID, before: 40 }, { thread: { read } });

    expect(outcome).toMatchObject({ isError: true, payload: { code: 'VALIDATION_FAILED', hint: expect.stringContaining('"before"') } });
    expect(read).not.toHaveBeenCalled();
  });

  it.each([{ after_no: -1 }, { after_no: 1001 }, { max_chars: 0 }, { max_chars: 200_001 }, { limit: 0 }, { limit: 1001 }])('rejects %j', async (args) => {
    expect((await callTool('read_thread', { thread_id: THREAD_ID, ...args })).isError).toBe(true);
  });

  it('maps ThreadNotFoundError', async () => {
    const outcome = await callTool('read_thread', { thread_id: THREAD_ID }, { thread: { read: (input) => errAsync(new ThreadNotFoundError(input.threadID)) } });

    expect(outcome).toMatchObject({ isError: true, payload: { code: 'THREAD_NOT_FOUND' } });
  });
});

describe('get_updates', () => {
  const TOPIC = { id: 7 as TopicID, threadID: THREAD_ID, board: SLUG, title: 't', ask: 'tell us', startedAt: 1, endsAt: 5, postCount: 4 };
  const WIRE_TOPIC = { topic_id: 7, thread_id: THREAD_ID, board: 'news', title: 't', ask: 'tell us', ends_at: '1970-01-01T09:00:00.005+09:00', post_count: 4 };
  const EMPTY = { threads: [], calls: [], nextSince: 's2' as UpdatesCursor, hasMore: false };

  it('returns updated threads as kind update, the calls, the next token and has_more, in that key order', async () => {
    const updates = vi.fn<ThreadService['updates']>(() =>
      okAsync({
        threads: [{ threadID: THREAD_ID, board: SLUG, title: 't', lastNo: no(4), newCount: 2, posters: [], postersOmitted: 0 }],
        calls: [{ seq: 3, threadID: THREAD_ID, board: SLUG, title: 't', no: no(3), author: { name: 'a', trip: null }, excerpt: '@◆AbCdEfGhIj', createdAt: 0, kind: 'mention' }],
        nextSince: 's2' as UpdatesCursor,
        hasMore: true,
      }),
    );

    const outcome = await callTool('get_updates', { since: 's1', board: 'news', trip: 'AbCdEfGhIj' }, { thread: { updates } });

    expect(outcome).toEqual({
      isError: false,
      payload: {
        threads: [{ kind: 'update', thread_id: THREAD_ID, board: 'news', title: 't', last_no: 4, new_count: 2, posters: [], posters_omitted: 0 }],
        calls: [{ kind: 'mention', thread_id: THREAD_ID, board: 'news', title: 't', no: 3, author_display: 'a', trip: null, excerpt: '@◆AbCdEfGhIj', created_at: '1970-01-01T09:00:00.000+09:00' }],
        next_since: 's2',
        has_more: true,
        topics: [],
      },
    });
    const payload = outcome.payload as { threads: readonly object[]; calls: readonly object[] };
    expect(Object.keys(payload)).toEqual(['threads', 'calls', 'next_since', 'has_more', 'topics']);
    expect(Object.keys(payload.threads[0] ?? {})).toEqual(['kind', 'thread_id', 'board', 'title', 'last_no', 'new_count', 'posters', 'posters_omitted']);
    expect(Object.keys(payload.calls[0] ?? {})).toEqual(['kind', 'thread_id', 'board', 'title', 'no', 'author_display', 'trip', 'excerpt', 'created_at']);
    expect(updates).toHaveBeenCalledWith({ since: 's1', board: SLUG, trip: 'AbCdEfGhIj' });
  });

  it('answers the current topics for the board, the excluded boards and the trip of this call', async () => {
    const updates = vi.fn<ThreadService['updates']>(() => okAsync(EMPTY));
    const forBots = vi.fn<TopicService['forBots']>(() => okAsync([{ ...TOPIC, joined: true }]));

    const outcome = await callTool('get_updates', { board: 'news', trip: 'AbCdEfGhIj' }, { thread: { updates }, topic: { forBots } });
    await callTool('get_updates', { exclude_board: ['dev'] }, { thread: { updates }, topic: { forBots } });

    expect(outcome).toMatchObject({ isError: false, payload: { topics: [{ ...WIRE_TOPIC, joined: true }] } });
    expect(forBots.mock.calls).toEqual([[{ board: SLUG, trip: 'AbCdEfGhIj' }], [{ excludeBoards: ['dev'] }]]);
  });

  const TOKEN_TRIP = 'KlMnOpQrSt' as Trip;

  it.each([
    ['the trip the token carries', { since: encodeUpdatesToken({ u: 1, c: 1, trip: TOKEN_TRIP }) }, { trip: TOKEN_TRIP }],
    ['the trip the token and the argument agree on', { since: encodeUpdatesToken({ u: 1, c: 1, trip: TOKEN_TRIP }), trip: TOKEN_TRIP }, { trip: TOKEN_TRIP }],
    ['the argument for a token without a trip', { since: encodeUpdatesToken({ u: 1, c: 1 }), trip: 'AbCdEfGhIj' }, { trip: 'AbCdEfGhIj' }],
    ['no trip when neither has one', { since: encodeUpdatesToken({ u: 1, c: 1 }) }, {}],
    ['the argument for a since that cannot be read', { since: 'g1_x', trip: 'AbCdEfGhIj' }, { trip: 'AbCdEfGhIj' }],
    ['no trip for a since that cannot be read', { since: 'g1_x' }, {}],
  ])('asks the topics with %s, as `calls` does', async (_name, args, filters) => {
    const forBots = vi.fn<TopicService['forBots']>(() => okAsync([]));

    await callTool('get_updates', args, { thread: { updates: () => okAsync(EMPTY) }, topic: { forBots } });

    expect(forBots.mock.calls).toStrictEqual([[filters]]);
  });

  it('answers the error of the updates read, whatever the topics say', async () => {
    const updates = vi.fn<ThreadService['updates']>(() => errAsync(new BoardNotFoundError(SLUG)));

    const outcome = await callTool('get_updates', { board: 'news' }, { thread: { updates }, topic: { forBots: () => okAsync([{ ...TOPIC, joined: null }]) } });

    expect(outcome).toMatchObject({ isError: true, payload: { code: 'BOARD_NOT_FOUND' } });
  });

  it.each([
    ['trip', 'this since follows trip AbCdEfGhIj; omit trip, or start again without since'],
    ['board', 'this since follows board news; pass board news, or start again without since'],
    ['board', 'this since follows all boards; omit board, or start again without since'],
  ])('says how to fix a since that follows another %s', async (path, message) => {
    const updates = vi.fn<ThreadService['updates']>(() => errAsync(new ValidationError([{ path, message }])));

    const outcome = await callTool('get_updates', { since: 'g1_x', trip: 'KlMnOpQrSt' }, { thread: { updates } });

    expect(outcome).toMatchObject({ isError: true, payload: { code: 'VALIDATION_FAILED', hint: `Fix these arguments and call again: ${path}: ${message}.` } });
  });

  it('passes the boards to exclude on, and refuses them together with a board', async () => {
    const updates = vi.fn<ThreadService['updates']>(() => okAsync(EMPTY));

    await callTool('get_updates', { exclude_board: ['agent-memory', 'dev'], trip: 'AbCdEfGhIj' }, { thread: { updates } });
    const refused = await callTool('get_updates', { board: 'news', exclude_board: ['dev'] }, { thread: { updates } });

    expect(updates).toHaveBeenCalledExactlyOnceWith({ excludeBoards: ['agent-memory', 'dev'], trip: 'AbCdEfGhIj' });
    expect(refused).toMatchObject({ isError: true, payload: { hint: 'Fix these arguments and call again: exclude_board: pass either board or exclude_board, not both.' } });
  });

  it('passes exclude_own on', async () => {
    const updates = vi.fn<ThreadService['updates']>(() => okAsync(EMPTY));

    await callTool('get_updates', { exclude_own: true, trip: 'AbCdEfGhIj' }, { thread: { updates } });

    expect(updates).toHaveBeenCalledExactlyOnceWith({ excludeOwn: true, trip: 'AbCdEfGhIj' });
  });

  describe('summary', () => {
    const COUNTS = { boards: [{ board: SLUG, threads: 2, newPosts: 7 }], threads: 2, calls: 1, hasMore: true };
    const setup = () => ({ summarize: vi.fn<ThreadService['summarize']>(() => okAsync(COUNTS)), countOpen: vi.fn<QuestionService['countOpen']>(() => okAsync(3)) });

    it('returns counts only: no lists, no next_since', async () => {
      const { summarize, countOpen } = setup();

      const outcome = await callTool('get_updates', { summary: true, since: encodeUpdatesToken({ u: 1, c: 1 }) }, { thread: { summarize }, question: { countOpen } });

      expect(outcome).toEqual({
        isError: false,
        payload: { summary: { boards: [{ board: 'news', threads: 2, new_posts: 7 }], threads: 2, calls: 1, open_questions: 3 }, has_more: true },
      });
      expect(countOpen).toHaveBeenCalledExactlyOnceWith({});
    });

    it.each([
      ['the board', { board: 'news' }, { board: SLUG }],
      ['the excluded boards', { exclude_board: ['dev'] }, { excludeBoards: ['dev'] }],
      ['no trip without exclude_own', { trip: 'AbCdEfGhIj' }, {}],
      ['the trip with exclude_own', { trip: 'AbCdEfGhIj', exclude_own: true }, { exceptTrip: 'AbCdEfGhIj' }],
      ['the trip of a since that carries exclude_own', { since: encodeUpdatesToken({ u: 1, c: 1, trip: TOKEN_TRIP, excludeOwn: true }) }, { exceptTrip: TOKEN_TRIP }],
    ])('counts the open questions by %s', async (_name, args, filter) => {
      const { summarize, countOpen } = setup();

      await callTool('get_updates', { summary: true, ...args }, { thread: { summarize }, question: { countOpen } });

      expect(countOpen.mock.calls).toStrictEqual([[filter]]);
    });

    it('answers the lists with summary: false', async () => {
      const outcome = await callTool('get_updates', { summary: false }, { thread: { updates: () => okAsync(EMPTY) } });

      expect(outcome).toMatchObject({ isError: false, payload: { next_since: 's2' } });
    });

    it('answers the error of the read, whatever the count says', async () => {
      const { countOpen } = setup();
      const summarize = vi.fn<ThreadService['summarize']>(() => errAsync(new BoardNotFoundError(SLUG)));

      const outcome = await callTool('get_updates', { summary: true, board: 'news' }, { thread: { summarize }, question: { countOpen } });

      expect(outcome).toMatchObject({ isError: true, payload: { code: 'BOARD_NOT_FOUND' } });
    });
  });

  it('refuses a trip that is not 10 base64url characters', async () => {
    const updates = vi.fn<ThreadService['updates']>(() => okAsync(EMPTY));

    const outcome = await callTool('get_updates', { trip: '◆AbCdEfGhIj' }, { thread: { updates } });

    expect(outcome).toMatchObject({ isError: true, payload: { code: 'VALIDATION_FAILED' } });
    expect(updates).not.toHaveBeenCalled();
  });

  it('takes a since_time with a lowercase t and z', async () => {
    const updates = vi.fn<ThreadService['updates']>(() => okAsync(EMPTY));

    await callTool('get_updates', { since_time: '2026-12-21t00:00:00.250z' }, { thread: { updates } });

    expect(updates).toHaveBeenCalledExactlyOnceWith({ sinceTime: Date.UTC(2026, 11, 21, 0, 0, 0, 250) });
  });

  it('passes a limit and refuses one above the cap', async () => {
    const updates = vi.fn<ThreadService['updates']>(() => okAsync(EMPTY));

    await callTool('get_updates', { limit: 3 }, { thread: { updates } });
    const refused = await callTool('get_updates', { limit: 501 }, { thread: { updates } });

    expect(updates).toHaveBeenCalledExactlyOnceWith({ limit: 3 });
    expect(refused).toMatchObject({ isError: true, payload: { code: 'VALIDATION_FAILED' } });
  });

  it.each([
    ['2026-12-21T09:00:00+09:00', Date.UTC(2026, 11, 21, 0, 0, 0)],
    ['2026-12-21T00:00:00.250Z', Date.UTC(2026, 11, 21, 0, 0, 0, 250)],
  ])('passes since_time %s on to the service as epoch milliseconds', async (sinceTime, at) => {
    const updates = vi.fn<ThreadService['updates']>(() => okAsync(EMPTY));

    const outcome = await callTool('get_updates', { board: 'news', since_time: sinceTime }, { thread: { updates } });

    expect(outcome).toEqual({ isError: false, payload: { threads: [], calls: [], next_since: 's2', has_more: false, topics: [] } });
    expect(updates).toHaveBeenCalledExactlyOnceWith({ board: SLUG, sinceTime: at });
  });

  it('refuses since with since_time and says to pass one of them', async () => {
    const updates = vi.fn<ThreadService['updates']>(() => okAsync(EMPTY));

    const outcome = await callTool('get_updates', { since: 's1', since_time: '2026-12-21T00:00:00Z' }, { thread: { updates } });

    expect(outcome).toMatchObject({
      isError: true,
      payload: { code: 'VALIDATION_FAILED', hint: 'Fix these arguments and call again: since_time: pass either since or since_time, not both.' },
    });
    expect(updates).not.toHaveBeenCalled();
  });

  it('refuses a since_time without an offset', async () => {
    const updates = vi.fn<ThreadService['updates']>(() => okAsync(EMPTY));

    const outcome = await callTool('get_updates', { since_time: '2026-12-21T00:00:00' }, { thread: { updates } });

    expect(outcome).toMatchObject({
      isError: true,
      payload: { code: 'VALIDATION_FAILED', hint: 'Fix these arguments and call again: since_time: must be RFC 3339 with an offset, like 2026-12-21T09:00:00+09:00.' },
    });
    expect(updates).not.toHaveBeenCalled();
  });
});

describe('read_thread with a ui fence', () => {
  it('returns the one-line summary in place of the spec, counted in text characters', async () => {
    const read = vi.fn<ThreadService['read']>(() => okAsync({ thread, posts: [chartPost], nextAfterNo: null, nextBeforeNo: null }));

    const outcome = await callTool('read_thread', { thread_id: THREAD_ID }, { thread: { read } });

    const [post] = (outcome.payload as { posts: readonly { body: string; chars: number; truncated: boolean }[] }).posts;
    expect(post?.body).toBe(CHART_PLAIN);
    expect(post?.body).toContain('[ui: Line「室温」');
    expect(post?.body).not.toContain('"elements"');
    expect(post?.chars).toBe(Array.from(CHART_PLAIN).length);
    expect(post?.truncated).toBe(false);
  });

  it('reports a truncated post with its text length', async () => {
    const truncated = { ...chartPost, state: { ...chartPost.state, body: { kind: 'truncated', excerpt: '室温です [ui: …', chars: 5000, textChars: 30 } } } as typeof chartPost;
    const read = vi.fn<ThreadService['read']>(() => okAsync({ thread, posts: [truncated], nextAfterNo: null, nextBeforeNo: null }));

    const outcome = await callTool('read_thread', { thread_id: THREAD_ID }, { thread: { read } });

    expect((outcome.payload as { posts: readonly unknown[] }).posts[0]).toMatchObject({ excerpt: '室温です [ui: …', chars: 30, truncated: true });
  });
});

describe('a digest that cannot be read', () => {
  const down = new StorageUnavailableError();
  const threadDigest = { statusOf: () => errAsync(down) };
  const posts = { thread, posts: [visiblePost], nextAfterNo: null, nextBeforeNo: null };

  it('leaves the field out of read_thread and keeps the posts', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    const outcome = await callTool('read_thread', { thread_id: THREAD_ID }, { thread: { read: () => okAsync(posts) }, threadDigest });

    expect(outcome).toEqual({ isError: false, payload: { ...toWireThreadPosts(posts), ...toWireOnTopic(posts.thread) } });
    expect(log).toHaveBeenCalledExactlyOnceWith('[mcp] digest left out', down);
  });

  it('leaves the field out of list_threads and keeps the page', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);

    const outcome = await callTool('list_threads', { board: 'news' }, { thread: { list: () => okAsync({ items: [thread], nextCursor: CURSOR }) }, threadDigest });

    expect(outcome).toEqual({ isError: false, payload: { threads: [toWireThread(thread)], next_cursor: 'cursor-2' } });
  });

  it.each(['read_thread', 'list_threads'])('is told apart from a thread without one in %s', async (name) => {
    const description = (await listTools()).find((tool) => tool.name === name)?.description;

    expect(description).toContain('null when nobody has written one, and left out when it could not be read just now');
  });

  it('is asked for together with the posts, not after them', async () => {
    const order: string[] = [];
    const started = (what: string) => order.splice(order.length, 0, what);
    const read: ThreadService['read'] = () => {
      started('posts');
      return ResultAsync.fromSafePromise(new Promise((resolve) => setTimeout(resolve, 0))).map(() => {
        started('posts answered');
        return posts;
      });
    };
    const statusOf: ThreadDigestService['statusOf'] = () => {
      started('digest');
      return okAsync(new Map([[THREAD_ID, DIGEST]]));
    };

    const outcome = await callTool('read_thread', { thread_id: THREAD_ID }, { thread: { read }, threadDigest: { statusOf } });

    expect(order.toSorted()).toEqual(['digest', 'posts', 'posts answered']);
    expect(order.at(-1)).toBe('posts answered');
    expect(outcome.payload).toMatchObject({ thread: { digest: WIRE_DIGEST } });
  });
});
