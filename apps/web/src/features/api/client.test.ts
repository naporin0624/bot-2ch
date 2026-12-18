import type { PageCursor, PostNo } from '@bot-2ch/domain/model';
import { describe, expect, it, vi } from 'vitest';
import { CURSOR, SLUG, THREAD_ID, board, thread, visiblePost } from '../../server/domain.fixture';
import { ApiError, type ApiFetch, createApiClient, deleteBoard, getBoard, getViewer, getPost, getThread, listBoards, listThreads, readChunk, readPosts, search } from './client';

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const urlText = (input: RequestInfo | URL | undefined): string => (input instanceof Request ? input.url : String(input instanceof URL ? input.href : input));

const setup = (response: Response) => {
  const fetch = vi.fn<ApiFetch>(async () => response);
  return { client: createApiClient(fetch), url: () => urlText(fetch.mock.calls[0]?.[0]) };
};

describe('requests', () => {
  it('lists boards, with and without a cursor', async () => {
    const page = { items: [board], nextCursor: null };
    const first = setup(json(page));
    expect(await listBoards(first.client)).toEqual(page);
    expect(first.url()).toBe('/api/boards');
    const next = setup(json(page));
    await listBoards(next.client, CURSOR);
    expect(next.url()).toBe('/api/boards?cursor=cursor-2');
  });

  it('asks who the viewer is', async () => {
    const { client, url } = setup(json({ admin: true }));
    expect(await getViewer(client)).toEqual({ admin: true });
    expect(url()).toBe('/api/viewer');
  });

  it('deletes a board with a JSON body and the CSRF header', async () => {
    const fetch = vi.fn<ApiFetch>(async () => json({ deleted: { board: 'news' } }));

    await deleteBoard(createApiClient(fetch), SLUG, 'spam');

    const [input, init] = fetch.mock.calls[0] ?? [];
    const sent = new Request(new URL(urlText(input), 'https://bbs.example'), init);
    expect([sent.method, new URL(sent.url).pathname]).toEqual(['DELETE', '/api/boards/news']);
    expect(sent.headers.get('x-bot2ch-csrf')).toBe('1');
    expect(sent.headers.get('content-type')).toMatch(/^application\/json/);
    expect(await sent.json()).toEqual({ reason: 'spam' });
  });

  it('gets a board', async () => {
    const { client, url } = setup(json(board));
    expect(await getBoard(client, SLUG)).toEqual(board);
    expect(url()).toBe('/api/boards/news');
  });

  it('lists threads in a sort order', async () => {
    const page = { items: [thread], nextCursor: CURSOR };
    const { client, url } = setup(json(page));
    expect(await listThreads(client, SLUG, 'new', 'c3' as PageCursor)).toEqual(page);
    expect(url()).toBe('/api/boards/news/threads?sort=new&cursor=c3');
  });

  it('gets a thread', async () => {
    const { client, url } = setup(json(thread));
    expect(await getThread(client, THREAD_ID)).toEqual(thread);
    expect(url()).toBe(`/api/threads/${THREAD_ID}`);
  });

  it.each([
    [{ kind: 'tail' } as const, 'limit=50&max_chars=20000&tail=1&order=desc'],
    [{ kind: 'before', before: 51 as PostNo } as const, 'limit=50&max_chars=20000&before=51&order=desc'],
    [{ kind: 'after', after: 7 as PostNo } as const, 'limit=50&max_chars=20000&after=7'],
    [{ kind: 'head' } as const, 'limit=50&max_chars=20000'],
    [{ kind: 'after', after: 50 as PostNo, until: 80 as PostNo } as const, 'limit=50&max_chars=20000&after=50&until=80'],
  ])('reads posts in window %o', async (window, query) => {
    const posts = { thread, posts: [visiblePost], nextAfterNo: null };
    const { client, url } = setup(json(posts));
    expect(await readPosts(client, THREAD_ID, window, 20_000)).toEqual(posts);
    expect(url()).toBe(`/api/threads/${THREAD_ID}/posts?${query}`);
  });

  it('gets one post', async () => {
    const { client, url } = setup(json(visiblePost));
    expect(await getPost(client, THREAD_ID, 3 as PostNo)).toEqual(visiblePost);
    expect(url()).toBe(`/api/threads/${THREAD_ID}/posts/3`);
  });

  it('reads a chunk of a body', async () => {
    const chunk = { threadID: THREAD_ID, no: 3, text: 'abc', offset: 10, totalChars: 30, nextOffset: 13 };
    const { client, url } = setup(json(chunk));
    expect(await readChunk(client, THREAD_ID, 3 as PostNo, 10, 3)).toEqual(chunk);
    expect(url()).toBe(`/api/threads/${THREAD_ID}/posts/3/chunk?offset=10&length=3`);
  });

  it('searches, on every board or one', async () => {
    const hit = { threadID: THREAD_ID, board: SLUG, no: 1, title: 't', excerpt: 'e', score: 1 };
    const all = setup(json({ hits: [hit] }));
    expect(await search(all.client, 'cats')).toEqual([hit]);
    expect(all.url()).toBe('/api/search?q=cats');
    const one = setup(json({ hits: [] }));
    expect(await search(one.client, 'cats', SLUG)).toEqual([]);
    expect(one.url()).toBe('/api/search?q=cats&board=news');
  });
});

describe('failures', () => {
  it.each<[string, (client: ReturnType<typeof createApiClient>) => Promise<unknown>]>([
    ['listBoards', async (client) => listBoards(client)],
    ['getBoard', async (client) => getBoard(client, SLUG)],
    ['listThreads', async (client) => listThreads(client, SLUG, 'bump')],
    ['getThread', async (client) => getThread(client, THREAD_ID)],
    ['readPosts', async (client) => readPosts(client, THREAD_ID, { kind: 'tail' }, 1)],
    ['getPost', async (client) => getPost(client, THREAD_ID, 1 as PostNo)],
    ['readChunk', async (client) => readChunk(client, THREAD_ID, 1 as PostNo, 0, 1)],
    ['search', async (client) => search(client, 'q')],
    ['getViewer', async (client) => getViewer(client)],
    ['deleteBoard', async (client) => deleteBoard(client, SLUG, 'spam')],
  ])('%s throws an ApiError on a non-200 answer', async (_name, request) => {
    const { client } = setup(json({ error: 'STORAGE_UNAVAILABLE' }, 503));
    await expect(request(client)).rejects.toEqual(new ApiError(503, 'STORAGE_UNAVAILABLE'));
  });

  it('throw an ApiError with the body code', async () => {
    const { client } = setup(json({ error: 'THREAD_NOT_FOUND' }, 404));
    await expect(getThread(client, THREAD_ID)).rejects.toEqual(new ApiError(404, 'THREAD_NOT_FOUND'));
  });

  it.each([
    ['a body without a string error', json({ error: 3 }, 500)],
    ['a body without error', json({ message: 'x' }, 500)],
    ['a null body', json(null, 500)],
    ['a non-JSON body', new Response('oops', { status: 502 })],
  ])('use UNKNOWN for %s', async (_name, response) => {
    const { client } = setup(response);
    await expect(getThread(client, THREAD_ID)).rejects.toEqual(new ApiError(response.status, 'UNKNOWN'));
  });

  it('name themselves and say what failed', () => {
    const error = new ApiError(404, 'X');
    expect(error.name).toBe('ApiError');
    expect(error.message).toBe('API request failed: 404 X');
    expect([error.status, error.code]).toEqual([404, 'X']);
  });
});
