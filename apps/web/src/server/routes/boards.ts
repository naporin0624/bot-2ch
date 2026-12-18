import { Hono } from 'hono';
import { z } from 'zod';
import { errorBody, errorHeaders } from '../http-error';
import { listBoardsQuery, listThreadsQuery } from '@bot-2ch/domain/read-params';
import { boardSlugSchema } from '@bot-2ch/domain/schemas';
import { titleSearchLimit } from '../middleware/search-limit';
import type { HonoEnv } from '../services/types';
import { validate } from './validate';

const slugParam = z.object({ slug: boardSlugSchema });

export const boardRoutes = new Hono<HonoEnv>()
  .get('/', validate('query', listBoardsQuery), async (c) =>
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
  .get('/:slug/threads', titleSearchLimit, validate('param', slugParam), validate('query', listThreadsQuery), async (c) =>
    c.var.services.thread.list({ board: c.req.valid('param').slug, ...c.req.valid('query') }).match(
      (page) => c.json(page, 200),
      (error) => c.json(errorBody(error), error.statusCode, errorHeaders(error)),
    ),
  );
