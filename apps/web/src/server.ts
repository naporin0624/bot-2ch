import handler from '@tanstack/react-start/server-entry';
import { Hono } from 'hono';
import { routeOf } from './server/routing';
import { runScheduled } from './server/scheduled';
import type { HonoEnv } from './server/services/types';
import { unimplementedServices } from './server/services/unimplemented';

export { RoomDO } from './realtime/room';

// Placeholder until createApp(makeServices) is mounted here.
const app = new Hono<HonoEnv>().all('*', (c) => c.json({ error: 'NOT_IMPLEMENTED' }, 501));

export default {
  fetch: async (request, env, ctx) => {
    switch (routeOf(new URL(request.url).pathname)) {
      case 'hono':
        return app.fetch(request, env, ctx);
      case 'start':
        return handler.fetch(request);
    }
  },
  scheduled: async (controller, _env, ctx) => {
    ctx.waitUntil(runScheduled(unimplementedServices, controller.scheduledTime));
  },
} satisfies ExportedHandler<Env>;
