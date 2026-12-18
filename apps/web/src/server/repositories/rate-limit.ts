import type { StorageUnavailableError } from '@bot-2ch/domain/errors';
import type { ResultAsync } from 'neverthrow';
import { fromStorage } from './d1';

export class MissingRateLimitBindingError extends Error {
  override readonly name = 'MissingRateLimitBindingError';
}

/** async: a missing binding, or one that throws synchronously, comes back as a rejection, never a crash. */
const limitOf = async (limiter: RateLimit | undefined, key: string): Promise<RateLimitOutcome> => {
  if (limiter === undefined) throw new MissingRateLimitBindingError('the rate limit binding is not configured');
  return limiter.limit({ key });
};

/** Workers Rate Limiting: `true` while the key is under its limit. */
export const createRateLimit =
  (limiter: RateLimit | undefined) =>
  (key: string): ResultAsync<boolean, StorageUnavailableError> =>
    fromStorage(limitOf(limiter, key)).map((outcome) => outcome.success);
