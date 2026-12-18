import { ForbiddenError } from '@bot-2ch/domain/errors';
import { createMiddleware } from 'hono/factory';
import { err, ok } from 'neverthrow';
import type { Result } from 'neverthrow';
import { CSRF_HEADER } from '../csrf-header';
import { errorBody } from '../http-error';
import { isSameOrigin } from '../services/realtime/origin';
import type { HonoEnv } from '../services/types';

// The UI's only write (an admin deleting a board) rides on the Access cookie, so it must prove it came from our
// page: the browser's own Origin, a header a cross-site form cannot set, and a JSON body (a preflighted request).

const JSON_TYPE = /^application\/json\s*(?:;|$)/i;

const isJSON = (contentType: string | null): boolean => JSON_TYPE.test(contentType ?? '');

export const checkCSRF = (request: Request): Result<Request, ForbiddenError> =>
  isSameOrigin(request) && request.headers.get(CSRF_HEADER) === '1' && isJSON(request.headers.get('content-type')) ? ok(request) : err(new ForbiddenError('cross-site request'));

export const requireSameOriginJSON = createMiddleware<HonoEnv>(async (c, next) =>
  checkCSRF(c.req.raw).match(
    async () => next(),
    (error) => c.json(errorBody(error), error.statusCode),
  ),
);
