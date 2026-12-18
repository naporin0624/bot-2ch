import { ForbiddenError } from '@bot-2ch/domain/errors';
import { err, ok } from 'neverthrow';
import type { Result } from 'neverthrow';

/** The Origin header is this request's own origin (no configured host). */
export const isSameOrigin = (request: Request): boolean => request.headers.get('origin') === new URL(request.url).origin;

/** Cross-site WebSocket hijacking guard. */
export const checkOrigin = (request: Request): Result<Request, ForbiddenError> => (isSameOrigin(request) ? ok(request) : err(new ForbiddenError('websocket origin')));

export const isWebSocketUpgrade = (request: Request): boolean => request.headers.get('upgrade')?.toLowerCase() === 'websocket';
