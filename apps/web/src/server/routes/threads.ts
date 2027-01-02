import { Hono } from 'hono';
import type { Context } from 'hono';
import { z } from 'zod';
import { errorBody, errorHeaders } from '../http-error';
import { REST_WINDOW, toPostWindow } from '../post-window';
import { postFor } from '@bot-2ch/domain/masked-attachment';
import { POSTS_PAGE, queryLimitSchema, readOrderSchema } from '@bot-2ch/domain/read-params';
import { boardSlugSchema, queryOffsetSchema, queryPostNoSchema, queryReadCharsSchema, reasonSchema, threadIDSchema } from '@bot-2ch/domain/schemas';
import { shareURLSchema } from '@bot-2ch/domain/share-token';
import { topicAskSchema, topicDaysSchema } from '@bot-2ch/domain/thread-topic';
import { requireSameOriginJSON } from '../middleware/csrf';
import type { HonoEnv, ThreadService } from '../services/types';
import type { PostNo, ThreadID } from '@bot-2ch/domain/model';
import { toTopicBody } from './topics';
import { validate } from './validate';

const idParam = z.object({ id: threadIDSchema });
const postParam = z.object({ id: threadIDSchema, no: queryPostNoSchema });
const deletionBody = z.object({ reason: reasonSchema });
const moveBody = z.object({ board: boardSlugSchema, reason: reasonSchema });
const topicBody = z.object({ ask: topicAskSchema, days: topicDaysSchema });
/** POST /:id/share takes no fields; the JSON body is what makes it a preflighted, same-origin request. */
const emptyBody = z.object({}).strict();
/** DELETE /:id/share names the link its page shows, in the body: the URL opens the thread to anyone, and logs keep request URLs. */
const revokeBody = z.object({ url: shareURLSchema });

/** The query of a thread read; the share host's `/s/:token/api/posts` takes the same one. */
export const postsQuery = z.object({
  after: queryPostNoSchema.optional(),
  until: queryPostNoSchema.optional(),
  before: queryPostNoSchema.optional(),
  around: queryPostNoSchema.optional(),
  tail: z.enum(['1', 'true']).optional(),
  max_chars: queryReadCharsSchema.optional(),
  limit: queryLimitSchema(POSTS_PAGE).optional(),
  order: readOrderSchema,
});

export type PostsQuery = z.infer<typeof postsQuery>;

export const chunkQuery = z.object({ offset: queryOffsetSchema.optional(), length: queryReadCharsSchema.optional() });

/** GET /:id/posts after validation: also what the share host answers for its thread. */
export const readThreadPosts = (thread: ThreadService, threadID: ThreadID, query: PostsQuery) => {
  const { max_chars: maxChars, limit, order, tail, ...window } = query;
  return toPostWindow({ ...window, tail: tail !== undefined }, REST_WINDOW).asyncAndThen((postWindow) => thread.read({ threadID, window: postWindow, maxChars, limit, order }));
};

/** The open pages draw the post as deleted, as after MCP delete_post; a lost signal costs them only until a reload. */
const notifyPostDeleted = (c: Context<HonoEnv>, threadID: ThreadID, no: PostNo): void => {
  c.executionCtx.waitUntil(
    c.var.services.realtime.notify({ kind: 'postDeleted', threadID, no }).match(
      () => undefined,
      (error) => console.error('[threads] postDeleted signal failed', threadID, no, error),
    ),
  );
};

export const threadRoutes = new Hono<HonoEnv>()
  .get('/:id', validate('param', idParam), async (c) =>
    c.var.services.thread.get(c.req.valid('param').id).match(
      (thread) => c.json(thread, 200),
      (error) => c.json(errorBody(error), error.statusCode, errorHeaders(error)),
    ),
  )
  .get('/:id/posts', validate('param', idParam), validate('query', postsQuery), async (c) =>
    readThreadPosts(c.var.services.thread, c.req.valid('param').id, c.req.valid('query')).match(
      (page) => c.json({ ...page, posts: page.posts.map((post) => postFor(c.var.reader ?? 'bot', post)) }, 200),
      (error) => c.json(errorBody(error), error.statusCode, errorHeaders(error)),
    ),
  )
  .get('/:id/posts/:no', validate('param', postParam), async (c) =>
    c.var.services.post.get(c.req.valid('param').id, c.req.valid('param').no).match(
      (post) => c.json(postFor(c.var.reader ?? 'bot', post), 200),
      (error) => c.json(errorBody(error), error.statusCode, errorHeaders(error)),
    ),
  )
  .get('/:id/posts/:no/chunk', validate('param', postParam), validate('query', chunkQuery), async (c) =>
    c.var.services.post.readChunk({ threadID: c.req.valid('param').id, no: c.req.valid('param').no, ...c.req.valid('query') }).match(
      (chunk) => c.json(chunk, 200),
      (error) => c.json(errorBody(error), error.statusCode, errorHeaders(error)),
    ),
  )
  // Admins only, by the guard inside the service (the same one as MCP delete_thread / delete_post).
  .delete('/:id', requireSameOriginJSON, validate('param', idParam), validate('json', deletionBody), async (c) => {
    const { principal } = c.var;
    if (principal == null) return c.json({ error: 'UNAUTHORIZED' } as const, 401);
    const threadID = c.req.valid('param').id;
    return c.var.services.moderation.deleteThread(principal, { threadID, reason: c.req.valid('json').reason }).match(
      () => c.json({ deleted: { threadID } }, 200),
      (error) => c.json(errorBody(error), error.statusCode, errorHeaders(error)),
    );
  })
  .delete('/:id/posts/:no', requireSameOriginJSON, validate('param', postParam), validate('json', deletionBody), async (c) => {
    const { principal } = c.var;
    if (principal == null) return c.json({ error: 'UNAUTHORIZED' } as const, 401);
    const { id: threadID, no } = c.req.valid('param');
    return c.var.services.moderation
      .deletePost(principal, { threadID, no, reason: c.req.valid('json').reason })
      .andTee(() => notifyPostDeleted(c, threadID, no))
      .match(
        () => c.json({ deleted: { threadID, no } }, 200),
        (error) => c.json(errorBody(error), error.statusCode, errorHeaders(error)),
      );
  })
  // Admins only, by the guard inside the service (the same one as MCP move_thread), which also signals the boards.
  .post('/:id/move', requireSameOriginJSON, validate('param', idParam), validate('json', moveBody), async (c) => {
    const { principal } = c.var;
    if (principal == null) return c.json({ error: 'UNAUTHORIZED' } as const, 401);
    const threadID = c.req.valid('param').id;
    return c.var.services.moderation.moveThread(principal, { threadID, ...c.req.valid('json') }).match(
      ({ from, to }) => c.json({ moved: { threadID, from, to } }, 200),
      (error) => c.json(errorBody(error), error.statusCode, errorHeaders(error)),
    );
  })
  // Admins only, by the guard inside the service (the same one as MCP set_topic).
  .post('/:id/topic', requireSameOriginJSON, validate('param', idParam), validate('json', topicBody), async (c) => {
    const { principal } = c.var;
    if (principal == null) return c.json({ error: 'UNAUTHORIZED' } as const, 401);
    const threadID = c.req.valid('param').id;
    return c.var.services.topic.set(principal, { threadID, ...c.req.valid('json') }).match(
      (topic) => c.json({ topic: toTopicBody(topic) }, 200),
      (error) => c.json(errorBody(error), error.statusCode, errorHeaders(error)),
    );
  })
  // The public link (docs/superpowers/plans/2026-12-21-public-share.md): read, publish and revoke from the page.
  .get('/:id/share', validate('param', idParam), async (c) => {
    c.header('Cache-Control', 'private, no-store');
    return c.var.services.share.status(c.req.valid('param').id).match(
      (share) => c.json({ share }, 200),
      (error) => c.json(errorBody(error), error.statusCode, errorHeaders(error)),
    );
  })
  .post('/:id/share', requireSameOriginJSON, validate('param', idParam), validate('json', emptyBody), async (c) => {
    c.header('Cache-Control', 'private, no-store');
    const { principal } = c.var;
    if (principal == null) return c.json({ error: 'UNAUTHORIZED' } as const, 401);
    return c.var.services.share.publish(c.req.valid('param').id, principal).match(
      (share) => c.json({ share }, 200),
      (error) => c.json(errorBody(error), error.statusCode, errorHeaders(error)),
    );
  })
  .delete('/:id/share', requireSameOriginJSON, validate('param', idParam), validate('json', revokeBody), async (c) => {
    c.header('Cache-Control', 'private, no-store');
    const { principal } = c.var;
    if (principal == null) return c.json({ error: 'UNAUTHORIZED' } as const, 401);
    const threadID = c.req.valid('param').id;
    return c.var.services.share.revoke(threadID, c.req.valid('json').url, principal).match(
      () => c.json({ revoked: { threadID } }, 200),
      (error) => c.json(errorBody(error), error.statusCode, errorHeaders(error)),
    );
  });
