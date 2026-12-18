import { ForbiddenError } from '@bot-2ch/domain/errors';
import { err, ok } from 'neverthrow';
import type { Result } from 'neverthrow';

/** Cross-site WebSocket hijacking guard: the Origin must be this request's own origin (no configured host). */
export const checkOrigin = (request: Request): Result<Request, ForbiddenError> =>
  request.headers.get('origin') === new URL(request.url).origin ? ok(request) : err(new ForbiddenError('websocket origin'));

export const isWebSocketUpgrade = (request: Request): boolean => request.headers.get('upgrade')?.toLowerCase() === 'websocket';
