import { Hono } from 'hono';
import { z } from 'zod';
import { errorBody, errorHeaders } from '../http-error';
import { searchLimit } from '../middleware/search-limit';
import { boardSlugSchema, searchModeSchema, searchQuerySchema, updatesCursorSchema } from '@bot-2ch/domain/schemas';
import type { HonoEnv } from '../services/types';
import { validate } from './validate';

export const searchRoutes = new Hono<HonoEnv>().get(
  '/',
  searchLimit,
  validate('query', z.object({ q: searchQuerySchema, board: boardSlugSchema.optional(), mode: searchModeSchema.optional() })),
  async (c) => {
    const { q, ...rest } = c.req.valid('query');
    return c.var.services.search.search({ query: q, ...rest }).match(
      (hits) => c.json({ hits }, 200),
      (error) => c.json(errorBody(error), error.statusCode, errorHeaders(error)),
    );
  },
);

export const updatesRoutes = new Hono<HonoEnv>().get('/', validate('query', z.object({ since: updatesCursorSchema.optional(), board: boardSlugSchema.optional() })), async (c) =>
  c.var.services.thread.updates(c.req.valid('query')).match(
    (updates) => c.json(updates, 200),
    (error) => c.json(errorBody(error), error.statusCode, errorHeaders(error)),
  ),
);
