import type { StorageUnavailableError } from '@bot-2ch/domain/errors';
import type { ResultAsync } from 'neverthrow';
import { fromStorage } from './d1';

/** Workers Rate Limiting: `true` while the key is under its limit. */
export const createRateLimit =
  (limiter: RateLimit) =>
  (key: string): ResultAsync<boolean, StorageUnavailableError> =>
    fromStorage(limiter.limit({ key })).map((outcome) => outcome.success);
