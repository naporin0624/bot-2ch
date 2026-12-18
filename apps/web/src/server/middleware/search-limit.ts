import { RateLimitedError } from '@bot-2ch/domain/errors';
import { createMiddleware } from 'hono/factory';
import { errorBody, errorHeaders } from '../http-error';
import { createRateLimit } from '../repositories/rate-limit';
import { ipTag } from '../services/realtime/admission';
import type { HonoEnv } from '../services/types';

// Search is limited per client IP (design spec §6) with SEARCH_RATE_LIMITER. A missing or failing limiter lets the
// search through (logged), like WS_RATE_LIMITER. The key is the client's network (an IPv6 /64). SSR forwards the page
// request's CF-Connecting-IP, so /search?q= counts too; a request without one is not counted.

/** The binding's period: a refused client may try again after it. */
export const SEARCH_RETRY_AFTER_MS = 60_000;

/** The limiter key of a client IP; none when the request carries no IP. */
export const searchLimitKey = (ip: string | undefined): string | undefined => (ip === undefined || ip === '' ? undefined : `search:${ipTag(ip)}`);

export const searchLimit = createMiddleware<HonoEnv>(async (c, next) => {
  const key = searchLimitKey(c.req.header('cf-connecting-ip'));
  if (key === undefined) return next();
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
