import { RateLimitedError, ValidationError, type DomainError, type DomainErrorCode, type ValidationIssue } from '@bot-2ch/domain/errors';

// REST error shape (adding-hono-service-routes): the status says it failed, the body only says why.

export type ErrorBody = { readonly error: DomainErrorCode } | { readonly error: 'VALIDATION_FAILED'; readonly details: readonly ValidationIssue[] };

export const errorBody = (error: DomainError): ErrorBody => (error instanceof ValidationError ? { error: error.code, details: error.issues } : { error: error.code });

/** `Retry-After` in whole seconds, rounded up so a client never retries early. */
export const errorHeaders = (error: DomainError): Record<string, string> => (error instanceof RateLimitedError ? { 'Retry-After': String(Math.ceil(error.retryAfterMs / 1000)) } : {});
