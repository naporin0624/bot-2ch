import { Hono } from 'hono';
import { errorBody, errorHeaders } from '../http-error';
import { searchLimit } from '../middleware/search-limit';
import { getUpdatesQuery, searchQuery } from '@bot-2ch/domain/read-params';
import type { HonoEnv } from '../services/types';
import { validate } from './validate';

export const searchRoutes = new Hono<HonoEnv>().get('/', searchLimit, validate('query', searchQuery), async (c) => {
  const { q, thread_id: threadID, ...rest } = c.req.valid('query');
  return c.var.services.search.search({ query: q, ...rest, ...(threadID === undefined ? {} : { threadID }) }).match(
    (page) => c.json(page, 200),
    (error) => c.json(errorBody(error), error.statusCode, errorHeaders(error)),
  );
});

export const updatesRoutes = new Hono<HonoEnv>().get('/', validate('query', getUpdatesQuery), async (c) =>
  c.var.services.thread.updates(c.req.valid('query')).match(
    (updates) => c.json(updates, 200),
    (error) => c.json(errorBody(error), error.statusCode, errorHeaders(error)),
  ),
);
