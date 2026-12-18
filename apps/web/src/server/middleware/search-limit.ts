import { RateLimitedError } from '@bot-2ch/domain/errors';
import { rateLimitKey } from '@bot-2ch/domain/rate-limit-key';
import { createMiddleware } from 'hono/factory';
import { errorBody, errorHeaders } from '../http-error';
import { createRateLimit } from '../repositories/rate-limit';
import type { HonoEnv } from '../services/types';

// Search is limited per verified Access principal (design spec §6) with SEARCH_RATE_LIMITER; it runs after
// accessAuth. SSR forwards the page's Access JWT, so /search?q= counts for the same principal. A missing or failing
// limiter lets the search through (logged), like WS_RATE_LIMITER.

/** The binding's period: a refused client may try again after it. */
export const SEARCH_RETRY_AFTER_MS = 60_000;

export const searchLimit = createMiddleware<HonoEnv>(async (c, next) => {
  const key = rateLimitKey('search', c.var.principal ?? undefined, c.env.ENVIRONMENT);
  const allowed = await createRateLimit(c.env.SEARCH_RATE_LIMITER)(key).match(
    (ok) => ok,
    (error) => {
      console.error('[search] rate limit unavailable', error);
      return true;
    },
  );
  if (allowed) return next();
  const refused = new RateLimitedError(SEARCH_RETRY_AFTER_MS);
  return c.json(errorBody(refused), refused.statusCode, errorHeaders(refused));
});
