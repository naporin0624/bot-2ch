import { Hono } from 'hono';
import { z } from 'zod';
import { errorBody, errorHeaders } from '../http-error';
import { toPostWindow } from '../post-window';
import { POSTS_PAGE, queryLimitSchema, readOrderSchema } from '@bot-2ch/domain/read-params';
import { queryCountSchema, queryOffsetSchema, queryPostNoSchema, threadIDSchema } from '@bot-2ch/domain/schemas';
import type { HonoEnv } from '../services/types';
import { validate } from './validate';

const idParam = z.object({ id: threadIDSchema });
const postParam = z.object({ id: threadIDSchema, no: queryPostNoSchema });

const postsQuery = z.object({
  after: queryPostNoSchema.optional(),
  until: queryPostNoSchema.optional(),
  before: queryPostNoSchema.optional(),
  around: queryPostNoSchema.optional(),
  tail: z.enum(['1', 'true']).optional(),
  max_chars: queryCountSchema.optional(),
  limit: queryLimitSchema(POSTS_PAGE).optional(),
  order: readOrderSchema,
});

export const threadRoutes = new Hono<HonoEnv>()
  .get('/:id', validate('param', idParam), async (c) =>
    c.var.services.thread.get(c.req.valid('param').id).match(
      (thread) => c.json(thread, 200),
      (error) => c.json(errorBody(error), error.statusCode, errorHeaders(error)),
    ),
  )
  .get('/:id/posts', validate('param', idParam), validate('query', postsQuery), async (c) => {
    const { max_chars: maxChars, limit, order, tail, ...window } = c.req.valid('query');
    return toPostWindow({ ...window, tail: tail !== undefined })
      .asyncAndThen((postWindow) => c.var.services.thread.read({ threadID: c.req.valid('param').id, window: postWindow, maxChars, limit, order }))
      .match(
        (posts) => c.json(posts, 200),
        (error) => c.json(errorBody(error), error.statusCode, errorHeaders(error)),
      );
  })
  .get('/:id/posts/:no', validate('param', postParam), async (c) =>
    c.var.services.post.get(c.req.valid('param').id, c.req.valid('param').no).match(
      (post) => c.json(post, 200),
      (error) => c.json(errorBody(error), error.statusCode, errorHeaders(error)),
    ),
  )
  .get('/:id/posts/:no/chunk', validate('param', postParam), validate('query', z.object({ offset: queryOffsetSchema.optional(), length: queryCountSchema.optional() })), async (c) =>
    c.var.services.post.readChunk({ threadID: c.req.valid('param').id, no: c.req.valid('param').no, ...c.req.valid('query') }).match(
      (chunk) => c.json(chunk, 200),
      (error) => c.json(errorBody(error), error.statusCode, errorHeaders(error)),
    ),
  );
