import { AttachmentGoneError, AttachmentNotFoundError, PostNotFoundError, ShareNotFoundError, StorageUnavailableError, ThreadNotFoundError } from '@bot-2ch/domain/errors';
import type { EpochMillis, Post, PostNo } from '@bot-2ch/domain/model';
import { errAsync, okAsync } from 'neverthrow';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { requestApp } from './app.fixture';
import type { DispatchAPI, RenderPage } from './app';
import { fileAttachment, goneFile, IMAGE_ID, imageAttachment, MASKED_SECRET, maskedImage, LARGE_GONE_AT, videoAttachment } from './attachment.fixture';
import { THREAD_ID, deletedPost, thread, visiblePost } from './domain.fixture';
import { fakeEnv, fakeExecutionContext } from './env.fixture';
import { createShareApp } from './share-app';
import { fakeServices, type ServiceOverrides } from './services/fake.fixture';
import type { AttachmentService, OGImageService, PostService, ShareService, ThreadService, TopicService } from './services/types';

const TOKEN = 'AbCdEfGhIjKlMnOpQrStUvWxYz0123456789-_AbCdE';
const OTHER_TOKEN = 'b'.repeat(43);
const HOST = 'https://share.example.test';
const NOT_FOUND = { error: 'NOT_FOUND' };
const head = { thread, posts: [visiblePost], nextAfterNo: null, nextBeforeNo: null };

const visibleState = visiblePost.state as Extract<Post['state'], { kind: 'visible' }>;

/** `visiblePost` as the share host tells it: nothing about the files as they were stored. */
const sharedState = { ...visibleState, attachments: visibleState.attachments.map(({ bytes: _bytes, sha256: _sha256, createdAt: _createdAt, ...shown }) => shown) };
const sharedPost = { ...visiblePost, state: sharedState };
const sharedHead = { ...head, posts: [sharedPost] };

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);

const PUBLIC_TAG = `"${IMAGE_ID}-public-2"`;

const stream = (text: string) => new Response(text).body ?? new ReadableStream<Uint8Array>();

type Limit = (options: RateLimitOptions) => Promise<RateLimitOutcome>;

/** Services that would answer every read, so a 404 proves the route was never reached. */
const readable = () => ({
  resolve: vi.fn<ShareService['resolve']>(() => okAsync(THREAD_ID)),
  list: vi.fn<ShareService['list']>(() => okAsync({ shares: [], truncated: false })),
  requireAttachment: vi.fn<ShareService['requireAttachment']>(() => okAsync(undefined)),
  read: vi.fn<ThreadService['read']>(() => okAsync(head)),
  getThread: vi.fn<ThreadService['get']>(() => okAsync(thread)),
  getPost: vi.fn<PostService['get']>(() => okAsync(visiblePost)),
  readChunk: vi.fn<PostService['readChunk']>(() => okAsync({ threadID: THREAD_ID, no: visiblePost.no, offset: 0, text: 'x', totalChars: 1, nextOffset: null, correctedBy: [] })),
  openShared: vi.fn<AttachmentService['openShared']>(() => okAsync({ kind: 'whole' as const, attachment: imageAttachment, body: stream('png') })),
  render: vi.fn<OGImageService['render']>(() => okAsync(PNG)),
  listTopics: vi.fn<TopicService['list']>(() => okAsync({ now: 1, topics: [] })),
});

type Fakes = ReturnType<typeof readable>;

const servicesOf = (fakes: Fakes, overrides: ServiceOverrides = {}) =>
  fakeServices({
    share: { resolve: fakes.resolve, list: fakes.list, requireAttachment: fakes.requireAttachment },
    thread: { read: fakes.read, get: fakes.getThread },
    post: { get: fakes.getPost, readChunk: fakes.readChunk },
    attachment: { openShared: fakes.openShared },
    ogImage: { render: fakes.render },
    topic: { list: fakes.listTopics },
    ...overrides,
  });

const setup = (options: { readonly overrides?: ServiceOverrides; readonly limit?: Limit; readonly renderPage?: RenderPage } = {}) => {
  const fakes = readable();
  const print = vi.fn<(line: string) => void>();
  const renderPage = vi.fn<RenderPage>(options.renderPage ?? (() => new Response('<html>shared</html>', { headers: { 'content-type': 'text/html' } })));
  const limit = vi.fn<Limit>(options.limit ?? (async () => ({ success: true })));
  const app = createShareApp(() => servicesOf(fakes, options.overrides), { print, renderPage });
  const env = fakeEnv({ SHARE_HOST: 'share.example.test', SHARE_RATE_LIMITER: { limit } });
  const request = (path: string, init: RequestInit = {}) => app.fetch(new Request(`${HOST}${path}`, init), env, fakeExecutionContext());
  return { fakes, print, renderPage, limit, request };
};

const untouched = (fakes: Fakes) => Object.values(fakes).every((fake) => fake.mock.calls.length === 0);

afterEach(() => {
  vi.restoreAllMocks();
});

describe('createShareApp: the request log', () => {
  it('never reads or summarizes a body, whatever the path', async () => {
    const { print, request } = setup();
    const body = JSON.stringify({ method: 'tools/call', params: { name: 'post', arguments: { author: 'a#b' } } });

    await request('/mcp', { method: 'POST', body, headers: { 'content-type': 'application/json', 'content-length': String(body.length) } });

    expect(print.mock.calls).toEqual([[expect.stringMatching(/^POST \/mcp -> 404 \d+ms$/)]]);
  });
});

describe('createShareApp: only the share routes exist', () => {
  it.each([
    '/',
    '/api/boards',
    '/api/hot',
    '/api/activity/boards',
    `/api/threads/${THREAD_ID}/posts`,
    `/api/threads/${THREAD_ID}`,
    `/api/threads/${THREAD_ID}/digest`,
    `/s/${TOKEN}/api/digest`,
    '/api/viewer',
    '/api/shares',
    '/api/topics',
    `/s/${TOKEN}/api/topics`,
    '/shared',
    '/mcp',
    `/ws/threads/${THREAD_ID}`,
    `/files/${IMAGE_ID}`,
    '/hot',
    '/search',
    '/trips/x',
    `/news/${THREAD_ID}`,
    `/s/${TOKEN}/api/boards`,
    `/s/${TOKEN}/api/threads/${THREAD_ID}/posts`,
    `/s/${TOKEN}/`,
    `/s/${TOKEN}/api`,
    '/og.png',
    `/s/${TOKEN}/og.png/`,
    `/s/${TOKEN}/og.jpg`,
    `/s/${TOKEN}/api/og.png`,
    '/s',
    '/sw.js',
  ])('answers %s with the JSON 404, before any service or the renderer', async (path) => {
    const { fakes, renderPage, request } = setup();

    const res = await request(path);

    expect([res.status, await res.json()]).toEqual([404, NOT_FOUND]);
    expect(renderPage).not.toHaveBeenCalled();
    expect(untouched(fakes)).toBe(true);
  });

  it.each([
    ['POST', `/s/${TOKEN}/api/posts`],
    ['PUT', `/s/${TOKEN}/api/posts`],
    ['DELETE', `/s/${TOKEN}/api/posts/1`],
    ['POST', `/s/${TOKEN}`],
    ['POST', `/s/${TOKEN}/og.png`],
    ['POST', '/mcp'],
    ['POST', `/api/threads/${THREAD_ID}/move`],
    ['POST', `/api/threads/${THREAD_ID}/topic`],
    ['DELETE', '/api/topics/7'],
  ])('answers %s %s with the JSON 404', async (method, path) => {
    const { fakes, renderPage, request } = setup();

    const res = await request(path, { method, body: '{}', headers: { 'content-type': 'application/json' } });

    expect([res.status, await res.json()]).toEqual([404, NOT_FOUND]);
    expect(renderPage).not.toHaveBeenCalled();
    expect(untouched(fakes)).toBe(true);
  });
});

describe('GET /s/:token/api/posts', () => {
  const query = '?limit=50&max_chars=20000';

  it('reads the shared thread with the same query as the thread route, and answers the same but for the stored files', async () => {
    const { fakes, request } = setup();
    const mainRead = vi.fn<ThreadService['read']>(() => okAsync(head));

    const res = await request(`/s/${TOKEN}/api/posts${query}`);
    const main = await requestApp(`/api/threads/${THREAD_ID}/posts${query}`, { thread: { read: mainRead } });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(sharedHead);
    expect(await main.json()).toEqual(head);
    expect(fakes.resolve).toHaveBeenCalledWith(TOKEN);
    expect(fakes.read.mock.calls).toEqual(mainRead.mock.calls);
  });

  it('keeps the rules of the thread inside Access', async () => {
    const ruled = { ...head, thread: { ...head.thread, rules: [{ type: 'text', props: { text: 'one track per post' } }] } };
    const { request } = setup({ overrides: { thread: { read: () => okAsync(ruled) } } });

    const res = await request(`/s/${TOKEN}/api/posts${query}`);

    expect(await res.json()).toEqual(sharedHead);
  });

  it.each(['?after=3&until=9', '?tail=1&limit=10', '?order=desc&before=20'])('passes the window %s on like the thread route', async (search) => {
    const { fakes, request } = setup();
    const mainRead = vi.fn<ThreadService['read']>(() => okAsync(head));

    await request(`/s/${TOKEN}/api/posts${search}`);
    await requestApp(`/api/threads/${THREAD_ID}/posts${search}`, { thread: { read: mainRead } });

    expect(fakes.read.mock.calls).toEqual(mainRead.mock.calls);
  });

  it('refuses a malformed query like the thread route', async () => {
    const { request } = setup();

    const res = await request(`/s/${TOKEN}/api/posts?limit=0`);
    const main = await requestApp(`/api/threads/${THREAD_ID}/posts?limit=0`);

    expect([res.status, await res.json()]).toEqual([main.status, await main.json()]);
  });

  it('answers HEAD', async () => {
    const { request } = setup();

    expect((await request(`/s/${TOKEN}/api/posts`, { method: 'HEAD' })).status).toBe(200);
  });

  it.each([
    ['an unknown or revoked token', { share: { resolve: () => errAsync(new ShareNotFoundError()) } }],
    ['a thread deleted after the token resolved', { thread: { read: () => errAsync(new ThreadNotFoundError(THREAD_ID)) } }],
  ])('answers %s with the same 404 as an unknown path', async (_name, overrides: ServiceOverrides) => {
    const { request } = setup({ overrides });

    const res = await request(`/s/${TOKEN}/api/posts`);
    const unknownPath = await request('/nope');

    expect([res.status, await res.text()]).toEqual([404, await unknownPath.text()]);
  });

  it('passes a storage failure on as 503', async () => {
    const { request } = setup({ overrides: { share: { resolve: () => errAsync(new StorageUnavailableError()) } } });

    const res = await request(`/s/${TOKEN}/api/posts`);

    expect([res.status, await res.json()]).toEqual([503, { error: 'STORAGE_UNAVAILABLE' }]);
  });
});

describe('GET /s/:token/api/posts/:no and /chunk', () => {
  it('reads one post of the shared thread', async () => {
    const { fakes, request } = setup();

    const res = await request(`/s/${TOKEN}/api/posts/1`);

    expect([res.status, await res.json()]).toEqual([200, sharedPost]);
    expect(fakes.getPost).toHaveBeenCalledWith(THREAD_ID, 1);
  });

  it('reads a chunk of a post with the thread route’s query', async () => {
    const { fakes, request } = setup();

    const res = await request(`/s/${TOKEN}/api/posts/1/chunk?offset=5&length=10`);

    expect(res.status).toBe(200);
    expect(fakes.readChunk).toHaveBeenCalledWith({ threadID: THREAD_ID, no: 1, offset: 5, length: 10 });
  });

  it('keeps a missing post a POST_NOT_FOUND inside a live share', async () => {
    const { request } = setup({ overrides: { post: { get: () => errAsync(new PostNotFoundError(THREAD_ID, 9 as PostNo)) } } });

    const res = await request(`/s/${TOKEN}/api/posts/9`);

    expect([res.status, await res.json()]).toEqual([404, { error: 'POST_NOT_FOUND' }]);
  });

  it.each([`/s/${TOKEN}/api/posts/1`, `/s/${TOKEN}/api/posts/1/chunk`])('answers %s of an unknown token with the 404 and reads nothing', async (path) => {
    const { fakes, request } = setup({ overrides: { share: { resolve: () => errAsync(new ShareNotFoundError()) } } });

    const res = await request(path);

    expect([res.status, await res.json()]).toEqual([404, NOT_FOUND]);
    expect(fakes.getPost).not.toHaveBeenCalled();
    expect(fakes.readChunk).not.toHaveBeenCalled();
  });
});

describe('the stored file behind an attachment', () => {
  const stored = [imageAttachment, videoAttachment, fileAttachment, goneFile];
  const holding: Post = { ...visiblePost, state: { ...visibleState, attachments: stored } };
  const overrides: ServiceOverrides = { thread: { read: () => okAsync({ ...head, posts: [holding] }) }, post: { get: () => okAsync(holding) } };
  const attachmentsOf = (post: { readonly state: { readonly attachments: readonly object[] } }) => post.state.attachments;

  it('stays inside Access: its digest, size and upload time are not in the JSON, what the page draws is', async () => {
    const { request } = setup({ overrides });
    const post: { readonly state: { readonly attachments: readonly object[] } } = await (await request(`/s/${TOKEN}/api/posts/1`)).json();
    const page: { readonly posts: readonly [typeof post] } = await (await request(`/s/${TOKEN}/api/posts`)).json();
    const { id, kind, filename, mime, retainUntil, masked, state, width, height, alt } = imageAttachment;

    expect(attachmentsOf(post)[0]).toEqual({ id, kind, filename, mime, retainUntil, masked, state, width, height, alt });
    expect(attachmentsOf(post).map((attachment) => Object.keys(attachment).filter((key) => ['bytes', 'sha256', 'createdAt'].includes(key)))).toEqual([[], [], [], []]);
    expect(page.posts[0]).toEqual(post);
    expect(await (await requestApp(`/api/threads/${THREAD_ID}/posts/1`, overrides)).json()).toEqual(holding);
  });

  it.each<Record<string, string>>([{}, { 'sec-fetch-site': 'same-origin', 'sec-fetch-mode': 'navigate' }])('shows only the kind of a masked one, to browsers too (%j)', async (headers) => {
    const post: Post = { ...visiblePost, state: { ...visibleState, attachments: [maskedImage] } };
    const { request } = setup({ overrides: { thread: { read: () => okAsync({ ...head, posts: [post] }) }, post: { get: () => okAsync(post) } } });
    const one = await (await request(`/s/${TOKEN}/api/posts/1`, { headers })).text();
    const page = await (await request(`/s/${TOKEN}/api/posts`, { headers })).text();

    expect(JSON.parse(one)).toMatchObject({ state: { attachments: [{ kind: 'masked', of: 'image', id: maskedImage.id, state: maskedImage.state }] } });
    for (const text of [one, page]) expect(text).not.toMatch(new RegExp(`${MASKED_SECRET}|"bytes"`));
  });

  it('is not in what the page reads in process for its loader data', async () => {
    const renderPage: RenderPage = async (_request, dispatchAPI: DispatchAPI) => dispatchAPI(new Request(`${HOST}/s/${TOKEN}/api/posts?limit=50&max_chars=20000`));
    const { request } = setup({ overrides, renderPage });
    const text = await (await request(`/s/${TOKEN}`)).text();

    expect(text).toContain(imageAttachment.filename);
    expect(text).not.toMatch(/sha256|"bytes"|abc123|1234/);
  });
});

describe('why a post was deleted', () => {
  const gone = { threadID: THREAD_ID, no: deletedPost.no, createdAt: deletedPost.createdAt, state: { kind: 'deleted', deletedAt: 1_700_000_200_000 } };
  const overrides: ServiceOverrides = {
    thread: { read: () => okAsync({ ...head, posts: [visiblePost, deletedPost] }) },
    post: { get: () => okAsync(deletedPost), readChunk: () => errAsync(new PostNotFoundError(THREAD_ID, deletedPost.no)) },
  };

  it('stays inside Access: the list, the post and its chunk leave the reason out, the thread routes keep it', async () => {
    const { request } = setup({ overrides });

    expect(await (await request(`/s/${TOKEN}/api/posts`)).json()).toEqual({ ...head, posts: [sharedPost, gone] });
    expect(await (await request(`/s/${TOKEN}/api/posts/2`)).json()).toEqual(gone);
    expect(await (await request(`/s/${TOKEN}/api/posts/2/chunk`)).json()).toEqual({ error: 'POST_NOT_FOUND' });
    expect(await (await requestApp(`/api/threads/${THREAD_ID}/posts/2`, overrides)).json()).toEqual(deletedPost);
  });

  it('is not in what the page reads in process for its loader data', async () => {
    const renderPage: RenderPage = async (_request, dispatchAPI: DispatchAPI) => dispatchAPI(new Request(`${HOST}/s/${TOKEN}/api/posts?limit=50&max_chars=20000`));
    const { request } = setup({ overrides, renderPage });

    expect(await (await request(`/s/${TOKEN}`)).json()).toEqual({ ...head, posts: [sharedPost, gone] });
  });
});

describe('questions and answers of other threads', () => {
  const inside = { threadID: THREAD_ID, no: 3 as PostNo, board: thread.board, title: thread.title };
  const outside = { threadID: '01JFZ8Y3X5K7M9N0P1Q2R3S4OT' as typeof THREAD_ID, no: 4 as PostNo, board: 'private' as typeof thread.board, title: 'himitsu' };
  const links = { question: { kind: 'answered' as const, answeredBy: [outside, inside] }, answers: [outside] };
  const linked: Post = { ...visiblePost, state: { ...visibleState, ...links } };
  const chunk = { threadID: THREAD_ID, no: visiblePost.no, offset: 0, text: 'x', totalChars: 1, nextOffset: null, correctedBy: [] };
  const overrides: ServiceOverrides = {
    thread: { read: () => okAsync({ ...head, posts: [linked] }) },
    post: { get: () => okAsync(linked), readChunk: () => okAsync({ ...chunk, ...links }) },
  };

  it('stay inside Access: only links within the shared thread are published', async () => {
    const { request } = setup({ overrides });
    const question = { kind: 'answered', answeredBy: [inside] };
    const shared = { ...sharedPost, state: { ...sharedState, question } };

    expect(await (await request(`/s/${TOKEN}/api/posts`)).json()).toEqual({ ...head, posts: [shared] });
    expect(await (await request(`/s/${TOKEN}/api/posts/1`)).json()).toEqual(shared);
    expect(await (await request(`/s/${TOKEN}/api/posts/1/chunk`)).json()).toEqual({ ...chunk, question });
    expect(await (await requestApp(`/api/threads/${THREAD_ID}/posts/1`, overrides)).json()).toEqual(linked);
  });

  it.each([
    ['open', { kind: 'open' as const }],
    ['answered elsewhere', { kind: 'answered' as const, answeredBy: [outside] }],
  ])('do not show in a question that is %s: it reads like a post without a mark', async (_name, question) => {
    const asked: Post = { ...visiblePost, state: { ...visibleState, question } };
    const { request } = setup({
      overrides: { thread: { read: () => okAsync({ ...head, posts: [asked] }) }, post: { get: () => okAsync(asked), readChunk: () => okAsync({ ...chunk, question }) } },
    });

    expect(await (await request(`/s/${TOKEN}/api/posts`)).json()).toEqual(sharedHead);
    expect(await (await request(`/s/${TOKEN}/api/posts/1`)).json()).toEqual(sharedPost);
    expect(await (await request(`/s/${TOKEN}/api/posts/1/chunk`)).json()).toEqual(chunk);
  });
});

describe('branches', () => {
  const other = { threadID: '01JFZ8Y3X5K7M9N0P1Q2R3S4OT' as typeof THREAD_ID, board: 'private' as typeof thread.board, title: 'himitsu' };
  const branches = { threads: [other], more: 7 };
  const left: Post = { ...visiblePost, state: { ...visibleState, branches } };
  const chunk = { threadID: THREAD_ID, no: visiblePost.no, offset: 0, text: 'x', totalChars: 1, nextOffset: null, correctedBy: [] };

  it('stay inside Access: neither the source of the shared thread nor a thread that left it, nor their number', async () => {
    const renderPage: RenderPage = async (_request, dispatchAPI: DispatchAPI) => dispatchAPI(new Request(`${HOST}/s/${TOKEN}/api/posts?limit=50&max_chars=20000`));
    const { request } = setup({
      renderPage,
      overrides: {
        thread: { read: () => okAsync({ ...head, thread: { ...head.thread, branchedFrom: { ...other, no: 4 as PostNo } }, posts: [left] }) },
        post: { get: () => okAsync(left), readChunk: () => okAsync({ ...chunk, branches }) },
      },
    });

    expect(await (await request(`/s/${TOKEN}/api/posts`)).json()).toEqual(sharedHead);
    expect(await (await request(`/s/${TOKEN}`)).json()).toEqual(sharedHead);
    expect(await (await request(`/s/${TOKEN}/api/posts/1`)).json()).toEqual(sharedPost);
    expect(await (await request(`/s/${TOKEN}/api/posts/1/chunk`)).json()).toEqual(chunk);
  });
});

describe('GET /s/:token/files/:id', () => {
  it('serves an attachment of the shared thread, cached for five minutes', async () => {
    const { fakes, request } = setup();

    const res = await request(`/s/${TOKEN}/files/${IMAGE_ID}`);

    expect([res.status, await res.text(), res.headers.get('content-type'), res.headers.get('cache-control')]).toEqual([200, 'png', 'image/png', 'private, max-age=300']);
    expect(fakes.requireAttachment).toHaveBeenCalledWith(THREAD_ID, IMAGE_ID);
    expect(fakes.openShared).toHaveBeenCalledWith(IMAGE_ID, {});
  });

  it('serves one range', async () => {
    const { request } = setup({
      overrides: { attachment: { openShared: () => okAsync({ kind: 'part' as const, attachment: imageAttachment, body: stream('pn'), range: { offset: 0, length: 2 } }) } },
    });

    const res = await request(`/s/${TOKEN}/files/${IMAGE_ID}`, { headers: { range: 'bytes=0-1', 'if-range': '"etag"' } });

    expect([res.status, res.headers.get('content-range'), res.headers.get('cache-control')]).toEqual([206, `bytes 0-1/${imageAttachment.bytes}`, 'private, max-age=300']);
  });

  it('serves a rebuilt image whole for a range, with its own length and nothing that names the original', async () => {
    const { request } = setup({
      overrides: { attachment: { openShared: () => okAsync({ kind: 'cleaned' as const, attachment: imageAttachment, length: PNG.length, body: new Response(PNG).body ?? new ReadableStream() }) } },
    });

    const res = await request(`/s/${TOKEN}/files/${IMAGE_ID}`, { headers: { range: 'bytes=0-1' } });

    expect([res.status, new Uint8Array(await res.arrayBuffer())]).toEqual([200, PNG]);
    expect(Object.fromEntries(res.headers)).toEqual({
      'accept-ranges': 'none',
      'cache-control': 'private, max-age=300',
      'content-disposition': "inline; filename*=UTF-8''cat.png",
      'content-length': '4',
      'content-security-policy': "sandbox; default-src 'none'",
      'content-type': 'image/png',
      'cross-origin-resource-policy': 'same-origin',
      etag: PUBLIC_TAG,
      'referrer-policy': 'no-referrer',
      'x-content-type-options': 'nosniff',
      'x-robots-tag': 'noindex, nofollow',
    });
  });

  it.each([
    ['whole', { kind: 'whole' as const, attachment: imageAttachment, body: stream('png') }],
    ['a range', { kind: 'part' as const, attachment: imageAttachment, body: stream('pn'), range: { offset: 0, length: 2 } }],
    ['past the end', { kind: 'unsatisfiable' as const, attachment: imageAttachment }],
  ])('never names the digest of the stored file, and tags what it sends with a tag of its own (%s)', async (_name, content) => {
    const { request } = setup({ overrides: { attachment: { openShared: () => okAsync(content) } } });

    const res = await request(`/s/${TOKEN}/files/${IMAGE_ID}`);

    expect(res.headers.get('etag')).toBe(content.kind === 'unsatisfiable' ? null : PUBLIC_TAG);
    expect(JSON.stringify([...res.headers])).not.toContain(imageAttachment.sha256);
  });

  it('answers a withheld attachment with the 404', async () => {
    const { request } = setup({ overrides: { attachment: { openShared: () => errAsync(new AttachmentNotFoundError(IMAGE_ID)) } } });

    const res = await request(`/s/${TOKEN}/files/${IMAGE_ID}`);

    expect([res.status, await res.json(), res.headers.get('cache-control')]).toEqual([404, NOT_FOUND, 'no-store']);
  });

  it('does not cache a range past the end (416)', async () => {
    const { request } = setup({ overrides: { attachment: { openShared: () => okAsync({ kind: 'unsatisfiable' as const, attachment: imageAttachment }) } } });

    const res = await request(`/s/${TOKEN}/files/${IMAGE_ID}`, { headers: { range: 'bytes=999999-' } });

    expect([res.status, res.headers.get('cache-control')]).toEqual([416, 'no-store']);
  });

  it('passes Range and If-Range to the attachment service', async () => {
    const { fakes, request } = setup();

    await request(`/s/${TOKEN}/files/${IMAGE_ID}`, { headers: { range: 'bytes=0-1', 'if-range': '"etag"' } });

    expect(fakes.openShared).toHaveBeenCalledWith(IMAGE_ID, { range: 'bytes=0-1', ifRange: '"etag"' });
  });

  it('answers an attachment of another thread with the 404, without opening it', async () => {
    const { fakes, request } = setup({ overrides: { share: { resolve: () => okAsync(THREAD_ID), requireAttachment: () => errAsync(new ShareNotFoundError()) } } });

    const res = await request(`/s/${TOKEN}/files/${IMAGE_ID}`);

    expect([res.status, await res.json()]).toEqual([404, NOT_FOUND]);
    expect(fakes.openShared).not.toHaveBeenCalled();
  });

  it('answers an unknown token with the 404, without checking the attachment', async () => {
    const { fakes, request } = setup({ overrides: { share: { resolve: () => errAsync(new ShareNotFoundError()) } } });

    const res = await request(`/s/${TOKEN}/files/${IMAGE_ID}`);

    expect([res.status, await res.json()]).toEqual([404, NOT_FOUND]);
    expect(fakes.requireAttachment).not.toHaveBeenCalled();
  });

  it('answers a retired file with 410 and no body', async () => {
    const { request } = setup({ overrides: { attachment: { openShared: () => errAsync(new AttachmentGoneError(IMAGE_ID, LARGE_GONE_AT as EpochMillis)) } } });

    const res = await request(`/s/${TOKEN}/files/${IMAGE_ID}`);

    expect([res.status, await res.text(), res.headers.get('cache-control')]).toEqual([410, '', 'no-store']);
  });
});

describe('GET /s/:token/og.png', () => {
  it('draws the shared thread, cached for five minutes', async () => {
    const { fakes, request } = setup();

    const res = await request(`/s/${TOKEN}/og.png`);

    expect([res.status, res.headers.get('content-type'), res.headers.get('cache-control')]).toEqual([200, 'image/png', 'private, max-age=300']);
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(PNG);
    expect(fakes.resolve).toHaveBeenCalledWith(TOKEN);
    expect(fakes.getThread).toHaveBeenCalledWith(THREAD_ID);
    expect(fakes.render.mock.calls).toEqual([[{ title: thread.title, board: thread.board, postCount: thread.postCount }]]);
  });

  it('answers HEAD without a body', async () => {
    const { request } = setup();

    const res = await request(`/s/${TOKEN}/og.png`, { method: 'HEAD' });

    expect([res.status, res.headers.get('content-type'), await res.text()]).toEqual([200, 'image/png', '']);
  });

  it.each([
    ['an unknown or revoked token', { share: { resolve: () => errAsync(new ShareNotFoundError()) } }],
    ['a thread deleted after the token resolved', { thread: { get: () => errAsync(new ThreadNotFoundError(THREAD_ID)) } }],
  ])('answers %s with the same uncached 404 as an unknown path, and draws nothing', async (_name, overrides: ServiceOverrides) => {
    const { fakes, request } = setup({ overrides });

    const res = await request(`/s/${TOKEN}/og.png`);

    expect([res.status, await res.json(), res.headers.get('cache-control')]).toEqual([404, NOT_FOUND, 'no-store']);
    expect(fakes.render).not.toHaveBeenCalled();
  });

  it('answers a failed render with an uncached 503', async () => {
    const { request } = setup({ overrides: { ogImage: { render: () => errAsync(new StorageUnavailableError()) } } });

    const res = await request(`/s/${TOKEN}/og.png`);

    expect([res.status, await res.json(), res.headers.get('cache-control')]).toEqual([503, { error: 'STORAGE_UNAVAILABLE' }, 'no-store']);
  });
});

describe('GET /s/:token (the page)', () => {
  it('renders the page with the request', async () => {
    const { renderPage, request } = setup();

    const res = await request(`/s/${TOKEN}`);

    expect([res.status, await res.text()]).toEqual([200, '<html>shared</html>']);
    expect(renderPage.mock.calls[0]?.[0].url).toBe(`${HOST}/s/${TOKEN}`);
  });

  const dispatchOf = async (): Promise<{ readonly dispatch: DispatchAPI; readonly fakes: Fakes; readonly limit: ReturnType<typeof setup>['limit'] }> => {
    const { renderPage, request, fakes, limit } = setup();
    await request(`/s/${TOKEN}`, { headers: { 'cf-connecting-ip': '203.0.113.7' } });
    const dispatch = renderPage.mock.calls[0]?.[1];
    if (dispatch === undefined) throw new Error('renderPage was not called');
    return { dispatch, fakes, limit };
  };

  it('lets SSR read its own token’s API in process, without spending the limit again', async () => {
    const { dispatch, fakes, limit } = await dispatchOf();

    const res = await dispatch(new Request(`${HOST}/s/${TOKEN}/api/posts?limit=50`));

    expect([res.status, await res.json()]).toEqual([200, sharedHead]);
    expect(fakes.resolve).toHaveBeenCalledWith(TOKEN);
    expect(limit.mock.calls).toEqual([[{ key: 'share:203.0.113.7' }]]);
  });

  it.each([
    ['another token', `/s/${OTHER_TOKEN}/api/posts`, 'GET'],
    ['the page itself', `/s/${TOKEN}`, 'GET'],
    ['a file', `/s/${TOKEN}/files/${IMAGE_ID}`, 'GET'],
    ['the link preview image', `/s/${TOKEN}/og.png`, 'GET'],
    ['the main API', `/api/threads/${THREAD_ID}/posts`, 'GET'],
    ['a token prefix', `/s/${TOKEN.slice(0, 20)}/api/posts`, 'GET'],
    ['a write', `/s/${TOKEN}/api/posts`, 'POST'],
  ])('refuses %s from SSR with the JSON 404', async (_name, path, method) => {
    const { dispatch, fakes } = await dispatchOf();

    const res = await dispatch(new Request(`${HOST}${path}`, { method }));

    expect([res.status, await res.json()]).toEqual([404, NOT_FOUND]);
    expect(fakes.resolve).not.toHaveBeenCalled();
  });
});

describe('headers on every share-host answer', () => {
  const shareHeadersOf = (res: Response) => [res.headers.get('x-robots-tag'), res.headers.get('referrer-policy'), res.headers.get('cache-control')];
  const expected = (cacheControl: string) => ['noindex, nofollow', 'no-referrer', cacheControl];

  it.each([
    ['the page', `/s/${TOKEN}`],
    ['the posts', `/s/${TOKEN}/api/posts`],
    ['a 404', '/api/boards'],
  ])('sends them with %s, uncached', async (_name, path) => {
    const { request } = setup();

    expect(shareHeadersOf(await request(path))).toEqual(expected('no-store'));
  });

  it('sends them with a page whose headers are immutable (a redirect)', async () => {
    const { request } = setup({ renderPage: () => Response.redirect(`${HOST}/s/${TOKEN}`, 307) });

    const res = await request(`/s/${TOKEN}`);

    expect([res.status, ...shareHeadersOf(res)]).toEqual([307, ...expected('no-store')]);
  });

  it('keeps the cache control a route set', async () => {
    const { request } = setup();

    expect(shareHeadersOf(await request(`/s/${TOKEN}/files/${IMAGE_ID}`))).toEqual(expected('private, max-age=300'));
    expect(shareHeadersOf(await request(`/s/${TOKEN}/og.png`))).toEqual(expected('private, max-age=300'));
  });

  it('sends them with a 429', async () => {
    const { request } = setup({ limit: async () => ({ success: false }) });

    expect(shareHeadersOf(await request(`/s/${TOKEN}`))).toEqual(expected('no-store'));
  });

  it('sends them with a thrown 500', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { request } = setup({
      overrides: {
        share: {
          resolve: () => {
            throw new Error('boom');
          },
        },
      },
    });

    const res = await request(`/s/${TOKEN}/api/posts`);

    expect([res.status, await res.json()]).toEqual([500, { error: 'INTERNAL' }]);
    expect(shareHeadersOf(res)).toEqual(expected('no-store'));
  });

  it('sends them when building the services throws', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const app = createShareApp(
      () => {
        throw new Error('no bindings');
      },
      { print: () => undefined, renderPage: () => new Response('page') },
    );

    const res = await app.fetch(new Request(`${HOST}/s/${TOKEN}`), fakeEnv({ SHARE_RATE_LIMITER: { limit: async () => ({ success: true }) } }), fakeExecutionContext());

    expect([res.status, ...shareHeadersOf(res)]).toEqual([500, ...expected('no-store')]);
  });

  it('sends them when the page renderer throws', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { request } = setup({
      renderPage: () => {
        throw new Error('boom');
      },
    });

    const res = await request(`/s/${TOKEN}`);

    expect(res.status).toBe(500);
    expect(shareHeadersOf(res)).toEqual(expected('no-store'));
  });
});

describe('the rate limit by client IP', () => {
  it('spends the client IP’s bucket', async () => {
    const { limit, request } = setup();

    await request(`/s/${TOKEN}`, { headers: { 'cf-connecting-ip': '198.51.100.4' } });

    expect(limit.mock.calls).toEqual([[{ key: 'share:198.51.100.4' }]]);
  });

  it.each([
    ['no client IP', {}],
    ['an empty client IP', { 'cf-connecting-ip': '' }],
  ])('shares one bucket for %s', async (_name, headers: Record<string, string>) => {
    const { limit, request } = setup();

    await request('/nope', { headers });

    expect(limit.mock.calls).toEqual([[{ key: 'share:unknown' }]]);
  });

  it('spends one bucket for a whole IPv6 /64, so changing the address does not start a new one', async () => {
    const { limit, request } = setup();

    await request(`/s/${TOKEN}`, { headers: { 'cf-connecting-ip': '2001:db8:1:2::1' } });
    await request(`/s/${TOKEN}`, { headers: { 'cf-connecting-ip': '2001:db8:1:2:ffff::9' } });

    expect(limit.mock.calls).toEqual([[{ key: 'share:2001:db8:1:2::/64' }], [{ key: 'share:2001:db8:1:2::/64' }]]);
  });

  it('counts unknown paths too, so probing tokens spends the bucket', async () => {
    const { limit, request } = setup();

    await request('/api/boards');

    expect(limit).toHaveBeenCalledOnce();
  });

  it('answers 429 with Retry-After once the IP is over its limit, before any service', async () => {
    const { fakes, renderPage, request } = setup({ limit: async () => ({ success: false }) });

    const res = await request(`/s/${TOKEN}/api/posts`);

    expect([res.status, await res.json(), res.headers.get('retry-after')]).toEqual([429, { error: 'RATE_LIMITED' }, '60']);
    expect(untouched(fakes)).toBe(true);
    expect(renderPage).not.toHaveBeenCalled();
  });

  it('lets the request through, logged, when the limiter fails', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { request } = setup({ limit: async () => Promise.reject(new Error('limiter down')) });

    const res = await request(`/s/${TOKEN}/api/posts`);

    expect(res.status).toBe(200);
    expect(error).toHaveBeenCalledWith('[share] rate limit unavailable', expect.anything());
  });
});

describe('the request log', () => {
  it.each([`/s/${TOKEN}`, `/s/${TOKEN}/api/posts?after=1`, `/s/${TOKEN}/files/${IMAGE_ID}`, `/s/${TOKEN}/og.png`])('never prints the token of %s', async (path) => {
    const { print, request } = setup();

    await request(path);

    expect(print).toHaveBeenCalledOnce();
    expect(print.mock.calls[0]?.[0]).toMatch(/^GET \/s\/\*\*\*/);
    expect(print.mock.calls[0]?.[0]).not.toContain(TOKEN);
  });

  it('prints the status of a refused request', async () => {
    const { print, request } = setup({ limit: async () => ({ success: false }) });

    await request(`/s/${TOKEN}`);

    expect(print.mock.calls[0]?.[0]).toMatch(/^GET \/s\/\*\*\* -> 429 \d+ms$/);
  });
});
