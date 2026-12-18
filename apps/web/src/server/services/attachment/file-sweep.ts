import type { StorageUnavailableError } from '@bot-2ch/domain/errors';
import type { EpochMillis } from '@bot-2ch/domain/model';
import { okAsync } from 'neverthrow';
import type { ResultAsync } from 'neverthrow';
import type { FileListing, FileStore, ListedObject } from '../../repositories/ports';
import { runPrefixWalk } from '../sweep/prefix-walk';
import type { WalkLimits } from '../sweep/prefix-walk';
import { fromListing, fx } from './file-object';

type Storage<T> = ResultAsync<T, StorageUnavailableError>;

/** fx of one listed object: an unowned one past the grace is deleted; an owned or young one stays. */
const settleObject = (files: Pick<FileStore, 'delete'>, object: ListedObject, owned: boolean, now: EpochMillis): Storage<void> =>
  fx(fromListing(object.uploadedAt, owned, now)).reduce<Storage<void>>((acc, effect) => {
    switch (effect.kind) {
      case 'deleteObject':
        return acc.andThen(() => files.delete(object.key));
      default: {
        const _exhaustive: never = effect.kind;
        return _exhaustive;
      }
    }
  }, okAsync(undefined));

/** Settles every object of a page; a failing one is logged and counted, never stops the rest. */
const sweepPage = (listing: FileListing, files: Pick<FileStore, 'delete'>, objects: readonly ListedObject[], now: EpochMillis): ResultAsync<number, never> =>
  listing
    .owned(objects.map((object) => object.key))
    .andThen((owned) =>
      objects.reduce<Storage<number>>(
        (acc, object) =>
          acc.andThen((failures) =>
            settleObject(files, object, owned.has(object.key), now)
              .map(() => failures)
              .orElse((error) => {
                console.error('[sweeper] orphaned file failed', object.key, error);
                return okAsync(failures + 1);
              }),
          ),
        okAsync(0),
      ),
    )
    .orElse((error) => {
      // Without the owners nothing on this page may be deleted; the next walk comes back to it.
      console.error('[sweeper] file owners failed', error);
      return okAsync(1);
    });

/**
 * Cron: one run of the walk over files/ (services/sweep/prefix-walk.ts) that deletes objects no attachments row
 * owns past the grace (specs/file-object.qnt): uploads that died between their PUT and their INSERT. Returns the failures.
 */
export const sweepFiles = (listing: FileListing, files: Pick<FileStore, 'delete'>, now: EpochMillis, limits: WalkLimits): Storage<number> =>
  runPrefixWalk(
    {
      readMark: () => listing.readMark(),
      list: (startAfter, limit) => listing.list(startAfter, limit),
      settle: (objects) => sweepPage(listing, files, objects, now),
      writeMark: (mark) => listing.writeMark(mark),
    },
    limits,
  );
