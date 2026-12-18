import type { StorageUnavailableError } from '@bot-2ch/domain/errors';
import type { EpochMillis } from '@bot-2ch/domain/model';
import { okAsync } from 'neverthrow';
import type { ResultAsync } from 'neverthrow';
import type { BodyStore, ListedObject } from '../../repositories/ports';
import { fromListing, fx } from './body-object';

export type BodySweepLimits = { readonly pageSize: number; readonly maxPages: number };

type Storage<T> = ResultAsync<T, StorageUnavailableError>;

/** fx of one listed body: an orphan past the grace is deleted; a referenced or young one stays. */
const settleObject = (bodies: BodyStore, object: ListedObject, referenced: boolean, now: EpochMillis): Storage<void> =>
  fx(fromListing(object.uploadedAt, referenced, now)).reduce<Storage<void>>((acc, effect) => {
    switch (effect.kind) {
      case 'deleteObject':
        return acc.andThen(() => bodies.delete(object.key));
      default: {
        const _exhaustive: never = effect.kind;
        return _exhaustive;
      }
    }
  }, okAsync(undefined));

/** Settles every object of a page; a failing one is logged and counted, never stops the rest. */
const sweepPage = (bodies: BodyStore, objects: readonly ListedObject[], now: EpochMillis): Storage<number> =>
  bodies
    .referenced(objects.map((object) => object.key))
    .andThen((referenced) =>
      objects.reduce<Storage<number>>(
        (acc, object) =>
          acc.andThen((failures) =>
            settleObject(bodies, object, referenced.has(object.key), now)
              .map(() => failures)
              .orElse((error) => {
                console.error('[sweeper] orphaned body failed', object.key, error);
                return okAsync(failures + 1);
              }),
          ),
        okAsync(0),
      ),
    )
    .orElse((error) => {
      // Without the references nothing on this page may be deleted; the next walk comes back to it.
      console.error('[sweeper] body references failed', error);
      return okAsync(1);
    });

type Walk = { readonly startAfter: string | undefined; readonly page: number; readonly failures: number };

const walk = (bodies: BodyStore, now: EpochMillis, limits: BodySweepLimits, at: Walk): Storage<number> =>
  bodies.list(at.startAfter, limits.pageSize).andThen((listed) =>
    sweepPage(bodies, listed.objects, now).andThen((failed) => {
      const failures = at.failures + failed;
      // The end of bodies/: the next run starts from the first key again.
      if (!listed.more) return bodies.writeMark(undefined).map(() => failures);
      const last = listed.objects.at(-1)?.key ?? at.startAfter;
      if (at.page >= limits.maxPages) return bodies.writeMark(last).map(() => failures);
      return walk(bodies, now, limits, { startAfter: last, page: at.page + 1, failures });
    }),
  );

/**
 * Cron: walks bodies/ from where the last run stopped (at most `maxPages` pages) and deletes orphans
 * (specs/body-object.qnt), so every key is visited again within a bounded number of runs. Returns the failures.
 */
export const sweepBodies = (bodies: BodyStore, now: EpochMillis, limits: BodySweepLimits): Storage<number> =>
  bodies.readMark().andThen((startAfter) => walk(bodies, now, limits, { startAfter, page: 1, failures: 0 }));
