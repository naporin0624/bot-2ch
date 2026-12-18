import { StorageUnavailableError } from '@bot-2ch/domain/errors';
import type { EpochMillis } from '@bot-2ch/domain/model';
import { errAsync, okAsync } from 'neverthrow';
import type { ResultAsync } from 'neverthrow';
import type { BodyStore, FileListing } from '../repositories/ports';
import { sweepFiles } from '../services/attachment/file-sweep';
import { dispatchAttachment, lifecycleOf, runAttachmentFx, runThreadFx } from '../services/moderation/purge';
import type { PurgeDeps } from '../services/moderation/purge';
import { sweepBodies } from '../services/post/body-sweep';

// The hourly Cron (design spec §5): rebuild every row whose lifecycle still owes an effect and run its fx again,
// then walk bodies/ and files/ for objects nothing references.
// One failing row does not stop the others; the run fails (and is logged by runScheduled) if any did.

/** Rows per list in one run; the rest wait for the next run. */
export const SWEEP_BATCH = 100;
export const BODY_PAGES_PER_RUN = 10;
export const FILE_PAGES_PER_RUN = 10;

export type SweeperDeps = PurgeDeps & {
  readonly bodies: BodyStore;
  readonly fileListing: FileListing;
  /** Presigned upload sessions: expire, abort and delete (services/attachment/presigned.ts); resolves to its failures. */
  readonly sweepUploads: (now: EpochMillis) => Storage<number>;
};

type Storage<T> = ResultAsync<T, StorageUnavailableError>;

/** Runs `step` on every item; a failure is logged and counted, never stops the rest. */
const each = <T>(label: string, items: Storage<readonly T[]>, step: (item: T) => Storage<void>): Storage<number> =>
  items.andThen((list) =>
    list.reduce<Storage<number>>(
      (acc, item) =>
        acc.andThen((failures) =>
          step(item)
            .map(() => failures)
            .orElse((error) => {
              console.error(`[sweeper] ${label} failed`, error);
              return okAsync(failures + 1);
            }),
        ),
      okAsync(0),
    ),
  );

/** A step that fails as a whole (its listing failed) counts as one failure. */
const counted = (label: string, step: Storage<number>): Storage<number> =>
  step.orElse((error) => {
    console.error(`[sweeper] ${label} failed`, error);
    return okAsync(1);
  });

export const createSweeper =
  (deps: SweeperDeps) =>
  (now: EpochMillis): Storage<void> => {
    const steps: readonly (() => Storage<number>)[] = [
      () => counted('presigned uploads', deps.sweepUploads(now)),
      () =>
        counted(
          'expired uploads',
          each('sweep', deps.attachments.listExpired(now, SWEEP_BATCH), (record) => dispatchAttachment(deps, record, { kind: 'sweep', now }, now)),
        ),
      () =>
        counted(
          'attachment objects',
          each('deleteObject', deps.attachments.listObjectRequested(SWEEP_BATCH), (record) => runAttachmentFx(deps, record, record.lifecycle, now)),
        ),
      () =>
        counted(
          'thread purges',
          each('purge', deps.moderation.listUnpurged(SWEEP_BATCH), (record) => runThreadFx(deps, record, lifecycleOf(record), now)),
        ),
      () => counted('orphaned bodies', sweepBodies(deps.bodies, now, { pageSize: SWEEP_BATCH, maxPages: BODY_PAGES_PER_RUN })),
      () => counted('orphaned files', sweepFiles(deps.fileListing, deps.files, now, { pageSize: SWEEP_BATCH, maxPages: FILE_PAGES_PER_RUN })),
    ];
    return steps
      .reduce<Storage<number>>((acc, step) => acc.andThen((failures) => step().map((more) => failures + more)), okAsync(0))
      .andThen((failures) => (failures === 0 ? okAsync(undefined) : errAsync(new StorageUnavailableError({ cause: new Error(`${failures} sweep steps failed`) }))));
  };
