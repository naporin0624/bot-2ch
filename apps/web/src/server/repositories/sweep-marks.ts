import type { StorageUnavailableError } from '@bot-2ch/domain/errors';
import type { ResultAsync } from 'neverthrow';
import type { DB } from './d1';
import { fromStorage } from './d1';

/** One sweep_marks row: where a Cron walk over an R2 prefix stopped (undefined: start from the first key). */
export type SweepMark = {
  readonly read: () => ResultAsync<string | undefined, StorageUnavailableError>;
  readonly write: (lastKey: string | undefined) => ResultAsync<void, StorageUnavailableError>;
};

export const createSweepMark = (db: DB, name: string): SweepMark => ({
  read: () => fromStorage(db.$client.prepare('SELECT last_key FROM sweep_marks WHERE name = ?').bind(name).first<{ last_key: string }>()).map((row) => row?.last_key ?? undefined),
  write: (lastKey) =>
    fromStorage(
      lastKey === undefined
        ? db.$client.prepare('DELETE FROM sweep_marks WHERE name = ?').bind(name).run()
        : db.$client.prepare('INSERT INTO sweep_marks (name, last_key) VALUES (?1, ?2) ON CONFLICT (name) DO UPDATE SET last_key = ?2').bind(name, lastKey).run(),
    ).map(() => undefined),
});
