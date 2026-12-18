import type { Board, BoardSlug } from '@bot-2ch/domain/model';
import { okAsync } from 'neverthrow';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp, defaultAppDeps, type AppDeps, type RenderPage } from './app';
import { quietDeps, requestApp } from './app.fixture';
import { fakeEnv, fakeExecutionContext } from './env.fixture';
import { fakeServices } from './services/fake.fixture';
import { type VerifyAccessToken } from './middleware/access-auth';
import type { BoardService, MakeServices } from './services/types';

const board: Board = { slug: 'news' as BoardSlug, title: 'ニュース', description: '', createdAt: 1, lastPostedAt: 1 };

afterEach(() => {
  vi.restoreAllMocks();
});

describe('createApp', () => {
  it('builds services per request from that request’s env and ctx', async () => {
    const makeServices = vi.fn<MakeServices>(() => fakeServices({ board: { get: () => okAsync(board) } }));
    const app = createApp(makeServices, quietDeps);
    const env = fakeEnv({ ENVIRONMENT: 'development' });
    const ctx1 = fakeExecutionContext();
    const ctx2 = fakeExecutionContext();

    await app.request('/api/boards/news', {}, env, ctx1);
    const res = await app.request('/api/boards/news', {}, env, ctx2);

    expect(res.status).toBe(200);
    expect(makeServices).toHaveBeenCalledTimes(2);
    expect(makeServices.mock.calls[0]?.[0]).toBe(env);
    expect(makeServices.mock.calls[0]?.[1]).toBe(ctx1);
    expect(makeServices.mock.calls[1]?.[1]).toBe(ctx2);
  });

  it('rejects a request without an Access token before any route', async () => {
    const get = vi.fn<BoardService['get']>(() => okAsync(board));
    const app = createApp(() => fakeServices({ board: { get } }), quietDeps);

    const res = await app.request('/api/boards/news', {}, fakeEnv(), fakeExecutionContext());

    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: 'UNAUTHORIZED' });
    expect(get).not.toHaveBeenCalled();
  });

  it('uses the injected verifier and logs through the injected printer', async () => {
    const print = vi.fn<(line: string) => void>();
    const verifyAccessToken = vi.fn<VerifyAccessToken>(() => okAsync({ email: 'bot@example.com' }));
    const app = createApp(() => fakeServices({ board: { get: () => okAsync(board) } }), { verifyAccessToken, print, renderPage: quietDeps.renderPage });

    const res = await app.request('/api/boards/news', { headers: { 'cf-access-jwt-assertion': 'tok' } }, fakeEnv(), fakeExecutionContext());

    expect(res.status).toBe(200);
    expect(verifyAccessToken).toHaveBeenCalledOnce();
    expect(print).toHaveBeenCalledWith(expect.stringMatching(/^GET \/api\/boards\/news -> 200 \d+ms$/));
  });

  it('answers unknown API paths with a JSON 404', async () => {
    const res = await requestApp('/api/nope');

    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: 'NOT_FOUND' });
  });

  it('turns an unexpected throw into a logged 500', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    const res = await requestApp('/api/boards/news', {
      board: {
        get: () => {
          throw new Error('boom');
        },
      },
    });

    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: 'INTERNAL' });
    expect(error).toHaveBeenCalledWith('[app] unhandled error', new Error('boom'));
  });
});

// Which part of the one Hono app answers a path: the API (JSON 404 when no route matches) or the SSR renderer.
describe('createApp routing', () => {
  const pageDeps = (renderPage: RenderPage): AppDeps => ({ ...quietDeps, renderPage });
  const devRequest = async (app: ReturnType<typeof createApp>, path: string) => app.request(path, {}, fakeEnv({ ENVIRONMENT: 'development' }), fakeExecutionContext());
  const answerOf = (by: 'api' | 'page', path: string) => {
    switch (by) {
      case 'api':
        return { status: 404, body: JSON.stringify({ error: 'NOT_FOUND' }), renders: 0 };
      case 'page':
        return { status: 200, body: `page ${path}`, renders: 1 };
    }
  };

  it.each([
    ['/api', 'api'],
    ['/api/', 'api'],
    ['/api/nope', 'api'],
    ['/api/boards/news/nope/deeper', 'api'],
    ['/mcp/nope', 'api'],
    ['/ws', 'api'],
    ['/ws/', 'api'],
    ['/ws/nope', 'api'],
    ['/files', 'api'],
    ['/files/a/b', 'api'],
    ['/', 'page'],
    ['/apix', 'page'],
    ['/mcpx', 'page'],
    ['/wsx/threads', 'page'],
    ['/filesystem', 'page'],
    ['/news/01J0', 'page'],
    ['/search', 'page'],
    ['/board/api', 'page'],
  ] as const)('%s is answered by the %s', async (path, expected) => {
    const renderPage = vi.fn<RenderPage>((request) => new Response(`page ${new URL(request.url).pathname}`));
    const app = createApp(() => fakeServices(), pageDeps(renderPage));

    const res = await devRequest(app, path);

    expect({ status: res.status, body: await res.text(), renders: renderPage.mock.calls.length }).toEqual(answerOf(expected, path));
  });

  it.each([
    ['GET', '/api/boards/news', '"slug":"news"'],
    ['POST', '/mcp', '"tools":['],
  ] as const)('a matching API route answers %s %s before the JSON 404 and the pages', async (method, path, answer) => {
    const renderPage = vi.fn<RenderPage>(() => new Response('page'));
    const app = createApp(() => fakeServices({ board: { get: () => okAsync(board) } }), pageDeps(renderPage));
    const init: RequestInit =
      method === 'POST'
        ? { method, headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }) }
        : { method };

    const res = await app.request(path, init, fakeEnv({ ENVIRONMENT: 'development' }), fakeExecutionContext());

    expect({ status: res.status, answered: (await res.text()).includes(answer), renders: renderPage.mock.calls.length }).toEqual({ status: 200, answered: true, renders: 0 });
  });

  it.each(['/', '/news', '/news/01J0', '/search', '/apix', '/api', '/api/nope', '/ws/nope', '/files', '/mcp/nope'])(
    'the dispatcher answers %s with the JSON 404 and never renders a page',
    async (path) => {
      let dispatched: Response | undefined;
      const renderPage = vi.fn<RenderPage>(async (request, dispatchAPI) => {
        dispatched = await dispatchAPI(new Request(new URL(path, request.url)));
        return new Response('page');
      });
      const app = createApp(() => fakeServices(), pageDeps(renderPage));

      await devRequest(app, '/news');

      expect({ status: dispatched?.status, body: await dispatched?.text(), renders: renderPage.mock.calls.length }).toEqual({ status: 404, body: JSON.stringify({ error: 'NOT_FOUND' }), renders: 1 });
    },
  );

  it('lets the dispatcher reach a route mounted at a bare prefix (POST /mcp)', async () => {
    let dispatched: Response | undefined;
    const renderPage: RenderPage = async (request, dispatchAPI) => {
      dispatched = await dispatchAPI(
        new Request(new URL('/mcp', request.url), {
          method: 'POST',
          headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
          body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }),
        }),
      );
      return new Response('page');
    };
    const app = createApp(() => fakeServices(), pageDeps(renderPage));

    await devRequest(app, '/news');

    expect({ status: dispatched?.status, listed: (await dispatched?.text())?.includes('"tools":[') }).toEqual({ status: 200, listed: true });
  });

  it('answers a page whose render throws with the logged JSON 500', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const app = createApp(
      () => fakeServices(),
      pageDeps(() => {
        throw new Error('render failed');
      }),
    );

    const res = await devRequest(app, '/news');

    expect({ status: res.status, body: await res.json() }).toEqual({ status: 500, body: { error: 'INTERNAL' } });
    expect(logged).toHaveBeenCalledExactlyOnceWith('[app] unhandled error', new Error('render failed'));
  });

  it('lets a page reach the API in process through the dispatcher', async () => {
    const renderPage: RenderPage = async (request, dispatchAPI) => {
      const api = await dispatchAPI(new Request(new URL('/api/boards/news', request.url)));
      return new Response(`page with ${api.status} ${JSON.stringify(await api.json())}`);
    };
    const app = createApp(() => fakeServices({ board: { get: () => okAsync(board) } }), pageDeps(renderPage));

    const res = await devRequest(app, '/news');

    expect(await res.text()).toBe(`page with 200 ${JSON.stringify(board)}`);
  });

  it('never renders a page without Access', async () => {
    const renderPage = vi.fn<RenderPage>(() => new Response('page'));
    const app = createApp(() => fakeServices(), pageDeps(renderPage));

    const res = await app.request('/news', {}, fakeEnv(), fakeExecutionContext());

    expect(res.status).toBe(401);
    expect(renderPage).not.toHaveBeenCalled();
  });

  it('checks Access and logs a page request once', async () => {
    const print = vi.fn<(line: string) => void>();
    const verifyAccessToken = vi.fn<VerifyAccessToken>(() => okAsync({ email: 'bot@example.com' }));
    const app = createApp(() => fakeServices(), { verifyAccessToken, print, renderPage: () => new Response('page') });

    const res = await app.request('/news', { headers: { 'cf-access-jwt-assertion': 'tok' } }, fakeEnv(), fakeExecutionContext());

    expect(await res.text()).toBe('page');
    expect(verifyAccessToken).toHaveBeenCalledOnce();
    expect(print).toHaveBeenCalledExactlyOnceWith(expect.stringMatching(/^GET \/news -> 200 \d+ms$/));
  });
});

describe('defaultAppDeps', () => {
  it('prints request lines with console.info', () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => undefined);

    defaultAppDeps(quietDeps.renderPage).print('GET / -> 200 1ms');

    expect(info).toHaveBeenCalledWith('GET / -> 200 1ms');
  });

  it('verifies against the configured team domain', async () => {
    const result = await defaultAppDeps(quietDeps.renderPage).verifyAccessToken('not-a-jwt', {
      issuer: 'https://example.cloudflareaccess.com',
      audience: 'a',
      certsURL: 'https://example.cloudflareaccess.com/cdn-cgi/access/certs',
    });

    expect(result.isErr()).toBe(true);
  });
});
