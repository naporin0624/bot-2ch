import handler from '@tanstack/react-start/server-entry';
import type { ApiFetch } from './features/api/client';
import { createInProcessApiFetch } from './features/api/server-fetch';
import { createApp, createPagesApp, defaultAppDeps } from './server/app';
import { createRateLimit } from './server/repositories/rate-limit';
import { routeOf } from './server/routing';
import { runScheduled } from './server/scheduled';
import { makeRealtimeService } from './server/services/realtime';
import type { MakeServices } from './server/services/types';
import { makeWriteServices } from './server/write-services';

export { RoomDO } from './realtime/room';

// Built per request: env and ctx arrive with each request on Workers (design spec §3.2).
const makeServices: MakeServices = (env, ctx) => {
  const realtime = makeRealtimeService({ room: env.ROOM, waitUntil: (promise) => ctx.waitUntil(promise), environment: env.ENVIRONMENT, allowConnection: createRateLimit(env.WS_RATE_LIMITER) });
  return { ...makeWriteServices(env, ctx, realtime), realtime };
};

// Once per isolate: the Access JWKS cache lives as long as the isolate.
const deps = defaultAppDeps();
const app = createApp(makeServices, deps);
// SSR loaders reach the API in process (a Worker cannot fetch its own route); see features/api/server-fetch.ts.
const pages = createPagesApp(
  async (request, env, ctx) => handler.fetch(request, { context: { apiFetch: createInProcessApiFetch(request, async (apiRequest) => app.fetch(apiRequest, env, ctx)) } }),
  deps,
);

export default {
  fetch: async (request, env, ctx) => {
    switch (routeOf(new URL(request.url).pathname)) {
      case 'hono':
        return app.fetch(request, env, ctx);
      case 'start':
        return pages.fetch(request, env, ctx);
    }
  },
  scheduled: async (controller, env, ctx) => {
    ctx.waitUntil(runScheduled(makeServices(env, ctx), controller.scheduledTime));
  },
} satisfies ExportedHandler<Env>;

declare module '@tanstack/react-start' {
  interface Register {
    server: { requestContext: { readonly apiFetch: ApiFetch } };
  }
}
