import { StorageUnavailableError } from '@bot-2ch/domain/errors';
import type { Services } from './services/types';
import { errAsync, okAsync } from 'neverthrow';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { runScheduled } from './scheduled';
import { fakeServices } from './services/fake.fixture';

describe('runScheduled', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('sweeps expired uploads as of the scheduled time', async () => {
    const sweepExpired = vi.fn<Services['attachment']['sweepExpired']>(() => okAsync(undefined));
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    await runScheduled(fakeServices({ attachment: { sweepExpired } }), 1_700_000_000_000);

    expect(sweepExpired).toHaveBeenCalledExactlyOnceWith(1_700_000_000_000);
    expect(error).not.toHaveBeenCalled();
  });

  it('logs a failed sweep and resolves, so the cron run is not retried in a loop', async () => {
    const failure = new StorageUnavailableError();
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    await expect(runScheduled(fakeServices({ attachment: { sweepExpired: () => errAsync(failure) } }), 0)).resolves.toBeUndefined();

    expect(error).toHaveBeenCalledExactlyOnceWith('[scheduled] sweepExpired failed', failure);
  });
});
