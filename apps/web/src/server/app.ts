import { Hono, type Context } from 'hono';
import { createFactory } from 'hono/factory';
import { mcpRoutes } from './mcp/route';
import { accessAuth, cachedRemoteKeySets, createJoseVerifier, type VerifyAccessToken } from './middleware/access-auth';
import { requestLog } from './middleware/request-log';
import { boardRoutes } from './routes/boards';
import { fileRoutes } from './routes/files';
import { realtimeRoutes } from './routes/realtime';
import { searchRoutes, updatesRoutes } from './routes/search';
import { activityRoutes, hotRoutes, latestRoutes, mentionsRoutes } from './routes/social';
import { threadRoutes } from './routes/threads';
import { viewerRoutes } from './routes/viewer';
import type { HonoEnv, MakeServices } from './services/types';

/** Sends an API request through the app in process (accessAuth included): how SSR loaders reach the API. A page path is a JSON 404. */
export type DispatchAPI = (request: Request) => Promise<Response>;

/** Renders a TanStack Start page; it reaches the API only through `dispatchAPI`. */
export type RenderPage = (request: Request, dispatchAPI: DispatchAPI) => Response | Promise<Response>;

export type AppDeps = {
  readonly verifyAccessToken: VerifyAccessToken;
  readonly print: (line: string) => void;
  readonly renderPage: RenderPage;
};

/** Built once per isolate by the Worker entry: the JWKS cache lives as long as the isolate. */
export const defaultAppDeps = (renderPage: RenderPage): AppDeps => ({
  verifyAccessToken: createJoseVerifier(cachedRemoteKeySets()),
  // oxlint-disable-next-line no-console -- the request log is the observability record
  print: (line) => console.info(line),
  renderPage,
});

/** The API (design spec §3.1). `AppType` is its type, so the typed client never sees the pages. */
const apiRoutes = new Hono<HonoEnv>()
  .route('/api/boards', boardRoutes)
  .route('/api/threads', threadRoutes)
  .route('/api/search', searchRoutes)
  .route('/api/updates', updatesRoutes)
  .route('/api/viewer', viewerRoutes)
  .route('/api/mentions', mentionsRoutes)
  .route('/api/latest', latestRoutes)
  .route('/api/hot', hotRoutes)
  .route('/api/activity', activityRoutes)
  .route('/ws', realtimeRoutes)
  .route('/files', fileRoutes)
  .route('/mcp', mcpRoutes);

export type AppType = typeof apiRoutes;

const API_PREFIXES = ['/api', '/mcp', '/ws', '/files'];

/** `/api/*` also matches `/api` itself. */
const API_PATHS = API_PREFIXES.map((prefix) => `${prefix}/*`);

/** The paths API_PATHS matches: the prefix itself or anything under it. */
const isAPIPath = (pathname: string): boolean => API_PREFIXES.some((prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`));

const NOT_FOUND = { error: 'NOT_FOUND' } as const;

const notFound = (c: Context<HonoEnv>) => c.json(NOT_FOUND, 404);

/** Every other path is a page. accessAuth already ran in the parent app (design spec §8.4, Q6). */
const pagesRoutes = (renderPage: RenderPage, dispatchAPIOf: (c: Context<HonoEnv>) => DispatchAPI) => new Hono<HonoEnv>().all('*', async (c) => renderPage(c.req.raw, dispatchAPIOf(c)));

/** Genovese's callable DI (design spec §3.2), but services are built per request from env / ctx. */
export const createApp = (makeServices: MakeServices, deps: AppDeps) => {
  const factory = createFactory<HonoEnv>({
    initApp(app) {
      app.use(async (c, next) => {
        // Hono types its own ExecutionContext; on Workers it is the runtime's ctx.
        c.set('services', makeServices(c.env, c.executionCtx as ExecutionContext));
        await next();
      });
    },
  });

  // A page path would render a page inside the page (and a loader asking for its own page, forever).
  const dispatchAPIOf =
    (c: Context<HonoEnv>): DispatchAPI =>
    async (request) =>
      isAPIPath(new URL(request.url).pathname) ? app.fetch(request, c.env, c.executionCtx as ExecutionContext) : Response.json(NOT_FOUND, { status: 404 });

  const app = factory
    .createApp()
    .use(requestLog(deps.print))
    .use(accessAuth(deps.verifyAccessToken))
    .route('/', apiRoutes)
    // An API path that no route matched stays a JSON 404 and never reaches the SSR renderer.
    .on('ALL', API_PATHS, notFound)
    .route('/', pagesRoutes(deps.renderPage, dispatchAPIOf))
    .notFound(notFound)
    .onError((error, c) => {
      console.error('[app] unhandled error', error);
      return c.json({ error: 'INTERNAL' }, 500);
    });
  return app;
};
