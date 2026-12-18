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

const sweepPage = (bodies: BodyStore, objects: readonly ListedObject[], now: EpochMillis): Storage<void> =>
  bodies
    .referenced(objects.map((object) => object.key))
    .andThen((referenced) => objects.reduce<Storage<void>>((acc, object) => acc.andThen(() => settleObject(bodies, object, referenced.has(object.key), now)), okAsync(undefined)));

/** Cron: walks bodies/ page by page (at most `maxPages`) and deletes orphans (specs/body-object.qnt). */
export const sweepBodies = (bodies: BodyStore, now: EpochMillis, limits: BodySweepLimits, cursor?: string, page = 1): Storage<void> =>
  bodies
    .list(cursor, limits.pageSize)
    .andThen((listed) =>
      sweepPage(bodies, listed.objects, now).andThen(() => (listed.cursor !== undefined && page < limits.maxPages ? sweepBodies(bodies, now, limits, listed.cursor, page + 1) : okAsync(undefined))),
    );
