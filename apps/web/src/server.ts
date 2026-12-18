import handler from '@tanstack/react-start/server-entry';
import { createApp, createPagesApp, defaultAppDeps } from './server/app';
import { routeOf } from './server/routing';
import { runScheduled } from './server/scheduled';
import type { MakeServices } from './server/services/types';
import { unimplementedServices } from './server/services/unimplemented';

export { RoomDO } from './realtime/room';

// Phase 2 replaces this with the D1 / R2 / Room DO services built from env and ctx.
const makeServices: MakeServices = () => unimplementedServices;

// Once per isolate: the Access JWKS cache lives as long as the isolate.
const deps = defaultAppDeps();
const app = createApp(makeServices, deps);
const pages = createPagesApp(async (request) => handler.fetch(request), deps);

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
