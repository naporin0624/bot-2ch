import type { EpochMillis } from '@bot-2ch/domain/model';
import type { Services } from './services/types';

/** Cron (design spec §5): drop unattached uploads past their expiry and orphaned body objects. */
export const runScheduled = async (services: Services, now: EpochMillis): Promise<void> =>
  services.attachment.sweepExpired(now).match(
    () => undefined,
    (error) => console.error('[scheduled] sweepExpired failed', error),
  );
