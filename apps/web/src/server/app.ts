import { Hono } from 'hono';
import { createFactory } from 'hono/factory';
import { mcpRoutes } from './mcp/route';
import { accessAuth, cachedRemoteKeySets, createJoseVerifier, type VerifyAccessToken } from './middleware/access-auth';
import { requestLog } from './middleware/request-log';
import { boardRoutes } from './routes/boards';
import { fileRoutes } from './routes/files';
import { realtimeRoutes } from './routes/realtime';
import { searchRoutes, updatesRoutes } from './routes/search';
import { threadRoutes } from './routes/threads';
import type { HonoEnv, MakeServices } from './services/types';

export type AppDeps = {
  readonly verifyAccessToken: VerifyAccessToken;
  readonly print: (line: string) => void;
};

/** Built once per isolate by the Worker entry: the JWKS cache lives as long as the isolate. */
export const defaultAppDeps = (): AppDeps => ({
  verifyAccessToken: createJoseVerifier(cachedRemoteKeySets()),
  // oxlint-disable-next-line no-console -- the request log is the observability record
  print: (line) => console.info(line),
});

/** Genovese's callable DI (design spec §3.2), but services are built per request from env / ctx. */
export const createApp = (makeServices: MakeServices, deps: AppDeps = defaultAppDeps()) => {
  const factory = createFactory<HonoEnv>({
    initApp(app) {
      app.use(async (c, next) => {
        // Hono types its own ExecutionContext; on Workers it is the runtime's ctx.
        c.set('services', makeServices(c.env, c.executionCtx as ExecutionContext));
        await next();
      });
    },
  });

  return factory
    .createApp()
    .use(requestLog(deps.print))
    .use(accessAuth(deps.verifyAccessToken))
    .route('/api/boards', boardRoutes)
    .route('/api/threads', threadRoutes)
    .route('/api/search', searchRoutes)
    .route('/api/updates', updatesRoutes)
    .route('/ws', realtimeRoutes)
    .route('/files', fileRoutes)
    .route('/mcp', mcpRoutes)
    .notFound((c) => c.json({ error: 'NOT_FOUND' }, 404))
    .onError((error, c) => {
      console.error('[app] unhandled error', error);
      return c.json({ error: 'INTERNAL' }, 500);
    });
};

export type AppType = ReturnType<typeof createApp>;

/** TanStack Start pages sit behind the same Access check as the API (design spec §8.4, Q6). */
export const createPagesApp = (render: (request: Request, env: Env, ctx: ExecutionContext) => Response | Promise<Response>, deps: AppDeps = defaultAppDeps()) =>
  new Hono<HonoEnv>()
    .use(requestLog(deps.print))
    .use(accessAuth(deps.verifyAccessToken))
    // Hono types its own ExecutionContext; on Workers it is the runtime's ctx.
    .all('*', async (c) => render(c.req.raw, c.env, c.executionCtx as ExecutionContext));
