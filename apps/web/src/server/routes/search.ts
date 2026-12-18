import { Hono } from 'hono';
import { z } from 'zod';
import { errorBody, errorHeaders } from '../http-error';
import { boardSlugSchema, searchModeSchema, updatesCursorSchema } from '../schemas';
import type { HonoEnv } from '../services/types';
import { validate } from './validate';

/** Query length cap (design spec §6). */
export const MAX_QUERY_CHARS = 200;
export const searchQuerySchema = z.string().trim().min(1).max(MAX_QUERY_CHARS);

export const searchRoutes = new Hono<HonoEnv>().get('/', validate('query', z.object({ q: searchQuerySchema, board: boardSlugSchema.optional(), mode: searchModeSchema.optional() })), async (c) => {
  const { q, ...rest } = c.req.valid('query');
  return c.var.services.search.search({ query: q, ...rest }).match(
    (hits) => c.json({ hits }, 200),
    (error) => c.json(errorBody(error), error.statusCode, errorHeaders(error)),
  );
});

export const updatesRoutes = new Hono<HonoEnv>().get('/', validate('query', z.object({ since: updatesCursorSchema.optional(), board: boardSlugSchema.optional() })), async (c) =>
  c.var.services.thread.updates(c.req.valid('query')).match(
    (updates) => c.json(updates, 200),
    (error) => c.json(errorBody(error), error.statusCode, errorHeaders(error)),
  ),
);
