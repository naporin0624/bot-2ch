import type { MentionCursor, MentionSince } from '@bot-2ch/domain/mention-feed';
import { getMentionsQuery, hotThreadsQuery, latestPostsQuery, latestSpendsSearch } from '@bot-2ch/domain/social-params';
import { Hono } from 'hono';
import { errorBody, errorHeaders } from '../http-error';
import { searchLimit } from '../middleware/search-limit';
import type { HonoEnv } from '../services/types';
import { validate } from './validate';

export const mentionsRoutes = new Hono<HonoEnv>().get('/', validate('query', getMentionsQuery), async (c) => {
  const { since, cursor, ...rest } = c.req.valid('query');
  return c.var.services.social.mentions({ ...rest, ...(since === undefined ? {} : { since: since as MentionSince }), ...(cursor === undefined ? {} : { cursor: cursor as MentionCursor }) }).match(
    (page) => c.json(page, 200),
    (error) => c.json(errorBody(error), error.statusCode, errorHeaders(error)),
  );
});

// A text query (or a board alone, see latestSpendsSearch) spends a search once the request is valid.
export const latestRoutes = new Hono<HonoEnv>().get(
  '/',
  validate('query', latestPostsQuery),
  async (c, next) => (latestSpendsSearch(c.req.valid('query')) ? searchLimit(c, next) : next()),
  async (c) =>
    c.var.services.social.latest(c.req.valid('query')).match(
      (page) => c.json(page, 200),
      (error) => c.json(errorBody(error), error.statusCode, errorHeaders(error)),
    ),
);

export const hotRoutes = new Hono<HonoEnv>().get(
  '/',
  validate('query', hotThreadsQuery),
  async (c, next) => (c.req.valid('query').query === undefined ? next() : searchLimit(c, next)),
  async (c) => {
    const input = c.req.valid('query');
    return c.var.services.social.hot(input).match(
      (page) => c.json({ window: input.window, sort: input.sort, ...page }, 200),
      (error) => c.json(errorBody(error), error.statusCode, errorHeaders(error)),
    );
  },
);

export const activityRoutes = new Hono<HonoEnv>().get('/boards', async (c) =>
  c.var.services.social.boardActivity().match(
    (boards) => c.json({ boards }, 200),
    (error) => c.json(errorBody(error), error.statusCode, errorHeaders(error)),
  ),
);
