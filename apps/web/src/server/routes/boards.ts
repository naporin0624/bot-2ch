import { Hono } from 'hono';
import { z } from 'zod';
import { errorBody, errorHeaders } from '../http-error';
import { boardSlugSchema, pageCursorSchema, threadSortSchema } from '@bot-2ch/domain/schemas';
import type { HonoEnv } from '../services/types';
import { validate } from './validate';

const slugParam = z.object({ slug: boardSlugSchema });

export const boardRoutes = new Hono<HonoEnv>()
  .get('/', validate('query', z.object({ cursor: pageCursorSchema.optional() })), async (c) =>
    c.var.services.board.list(c.req.valid('query')).match(
      (page) => c.json(page, 200),
      (error) => c.json(errorBody(error), error.statusCode, errorHeaders(error)),
    ),
  )
  .get('/:slug', validate('param', slugParam), async (c) =>
    c.var.services.board.get(c.req.valid('param').slug).match(
      (board) => c.json(board, 200),
      (error) => c.json(errorBody(error), error.statusCode, errorHeaders(error)),
    ),
  )
  .get('/:slug/threads', validate('param', slugParam), validate('query', z.object({ sort: threadSortSchema.default('bump'), cursor: pageCursorSchema.optional() })), async (c) =>
    c.var.services.thread.list({ board: c.req.valid('param').slug, ...c.req.valid('query') }).match(
      (page) => c.json(page, 200),
      (error) => c.json(errorBody(error), error.statusCode, errorHeaders(error)),
    ),
  );
