import { createMcpHandler } from '@modelcontextprotocol/server';
import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { mcpBodyLimitBytes, readLimits } from '../limits';
import { allowSearch } from '../middleware/search-limit';
import type { HonoEnv } from '../services/types';
import { buildMcpServer } from './server';

/** `/mcp` on plain Hono (not createMcpHonoApp, whose Host check rejects the deployed host). Stateless, per request. */
export const mcpRoutes = new Hono<HonoEnv>()
  .use(async (c, next) => bodyLimit({ maxSize: mcpBodyLimitBytes(readLimits(c.env)), onError: (limited) => limited.json({ error: 'BODY_TOO_LARGE' }, 413) })(c, next))
  .all('/', async (c) => {
    const { principal, services } = c.var;
    // undefined: mounted on an app without accessAuth.
    if (principal == null) return c.json({ error: 'UNAUTHORIZED' }, 401);
    const handler = createMcpHandler(() => buildMcpServer({ services, principal, waitUntil: (promise) => c.executionCtx.waitUntil(promise), allowSearch: async () => allowSearch(c.env, principal) }), {
      legacy: 'stateless',
      maxRequestBodySize: mcpBodyLimitBytes(readLimits(c.env)),
      onerror: (error) => console.error('[mcp]', error.message),
    });
    return handler.fetch(c.req.raw);
  });
