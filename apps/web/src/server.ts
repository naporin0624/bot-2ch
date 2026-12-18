import handler from '@tanstack/react-start/server-entry';
import { Hono } from 'hono';
import type { HonoEnv } from './server/services/types';

export { RoomDO } from './realtime/room';

const HONO_PREFIXES = ['/api', '/mcp', '/ws', '/files'] as const;

const isHonoPath = (pathname: string): boolean => HONO_PREFIXES.some((prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`));

// Placeholder until the APP stream mounts createApp(makeServices) here.
const app = new Hono<HonoEnv>().all('*', (c) => c.json({ error: 'NOT_IMPLEMENTED' }, 501));

export default {
  fetch: async (request, env, ctx) => {
    if (isHonoPath(new URL(request.url).pathname)) return app.fetch(request, env, ctx);
    return handler.fetch(request);
  },
} satisfies ExportedHandler<Env>;
