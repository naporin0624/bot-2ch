import { ForbiddenError, PrincipalBannedError, RateLimitedError } from '@bot-2ch/domain/errors';
import type { StorageUnavailableError } from '@bot-2ch/domain/errors';
import type { Principal } from '@bot-2ch/domain/model';
import { rateLimitKey } from '@bot-2ch/domain/rate-limit-key';
import { err, errAsync, ok, okAsync } from 'neverthrow';
import type { Result, ResultAsync } from 'neverthrow';

/** The Workers Rate Limiting window is 60 s; a refused writer waits one window. */
export const RATE_LIMIT_RETRY_AFTER_MS = 60_000;

export type WriteGuardDeps = {
  /** env.ENVIRONMENT: development spends one shared bucket. */
  readonly environment: string;
  readonly isBanned: (principal: Principal) => ResultAsync<boolean, StorageUnavailableError>;
  /** `true` while the key is under its limit. */
  readonly limit: (key: string) => ResultAsync<boolean, StorageUnavailableError>;
};

export type WriteGuard = (principal: Principal) => ResultAsync<void, PrincipalBannedError | RateLimitedError | StorageUnavailableError>;

/** Every write first checks the ban list, then spends one unit of the principal's rate limit. */
export const createWriteGuard =
  (deps: WriteGuardDeps): WriteGuard =>
  (principal) =>
    deps
      .isBanned(principal)
      .andThen((banned) => (banned ? errAsync(new PrincipalBannedError(principal)) : okAsync(undefined)))
      .andThen(() => deps.limit(rateLimitKey('write', principal, deps.environment)))
      .andThen((allowed) => (allowed ? okAsync(undefined) : errAsync(new RateLimitedError(RATE_LIMIT_RETRY_AFTER_MS))));

/** ADMIN_PRINCIPALS: comma-separated principals; unset or blank means nobody. */
export const parseAdminPrincipals = (raw: string | undefined): ReadonlySet<string> =>
  new Set(
    (raw ?? '')
      .split(',')
      .map((entry) => entry.trim())
      .filter((entry) => entry !== ''),
  );

export type AdminGuard = (principal: Principal, action: string) => Result<void, ForbiddenError>;

export const createAdminGuard =
  (admins: ReadonlySet<string>): AdminGuard =>
  (principal, action) =>
    admins.has(principal) ? ok(undefined) : err(new ForbiddenError(action));
