import type { Principal } from './model';

// Whose Workers Rate Limiting bucket a request spends (design spec §6). Every route sits behind fail-closed Access,
// so the key is the verified principal, never the client IP. A stateless decision, like access-decision.ts.

export type RateLimitScope = 'write' | 'ws' | 'search';

export type RateLimitSubject =
  | { readonly kind: 'verified'; readonly principal: Principal }
  /** ENVIRONMENT=development: one shared bucket per scope. */
  | { readonly kind: 'development' }
  /** No principal outside development: accessAuth refuses it first; the bucket is shared, never unlimited. */
  | { readonly kind: 'unverified' };

export const rateLimitSubject = (principal: Principal | undefined, environment: string): RateLimitSubject => {
  if (environment === 'development') return { kind: 'development' };
  if (principal === undefined || principal === '') return { kind: 'unverified' };
  return { kind: 'verified', principal };
};

const bucketOf = (subject: RateLimitSubject): string => {
  switch (subject.kind) {
    case 'verified':
      return subject.principal;
    case 'development':
      return 'dev';
    case 'unverified':
      return 'unverified';
    default: {
      const _exhaustive: never = subject;
      return _exhaustive;
    }
  }
};

export const rateLimitKey = (scope: RateLimitScope, principal: Principal | undefined, environment: string): string => `${scope}:${bucketOf(rateLimitSubject(principal, environment))}`;
