import { RateLimitedError } from '@bot-2ch/domain/errors';
import type { Principal } from '@bot-2ch/domain/model';
import { rateLimitKey } from '@bot-2ch/domain/rate-limit-key';
import { createMiddleware } from 'hono/factory';
import { errorBody, errorHeaders } from '../http-error';
import { createRateLimit } from '../repositories/rate-limit';
import type { HonoEnv } from '../services/types';

// Search is limited per verified Access principal (design spec §6) with SEARCH_RATE_LIMITER; it runs after
// accessAuth. SSR forwards the page's Access JWT, so /search?q= counts for the same principal, and the MCP search
// tool spends the same bucket. A missing or failing limiter lets the search through (logged), like WS_RATE_LIMITER.

/** The binding's period: a refused client may try again after it. */
export const SEARCH_RETRY_AFTER_MS = 60_000;

/** Spends one search from the principal's bucket: `false` once it is over the limit. */
export const allowSearch = async (env: Env, principal: Principal | undefined): Promise<boolean> =>
  createRateLimit(env.SEARCH_RATE_LIMITER)(rateLimitKey('search', principal, env.ENVIRONMENT)).match(
    (ok) => ok,
    (error) => {
      console.error('[search] rate limit unavailable', error);
      return true;
    },
  );

export const searchLimit = createMiddleware<HonoEnv>(async (c, next) => {
  if (await allowSearch(c.env, c.var.principal ?? undefined)) return next();
  const refused = new RateLimitedError(SEARCH_RETRY_AFTER_MS);
  return c.json(errorBody(refused), refused.statusCode, errorHeaders(refused));
});

/** latest_posts / hot_threads: only a request with a text `query` spends a search. */
export const searchLimitWhenQueried = createMiddleware<HonoEnv>(async (c, next) => (c.req.query('query') === undefined ? next() : searchLimit(c, next)));
