import type { EpochMillis } from '@bot-2ch/domain/model';

// Mirrors specs/body-object.qnt. A long body is PUT to R2 before the numbering batch (staged); the batch either
// commits a post holding the key or fails, and a failed one asks for a compensating DELETE (orphaned{requested})
// until R2 confirms it (objectDeleted). The Cron rebuilds listed objects with fromListing and runs the same fx.

/** Whether R2 still holds the object of an orphaned body. */
export type BodyObjectMark = 'requested' | 'done';

export type BodyObject = { readonly kind: 'staged' } | { readonly kind: 'committed' } | { readonly kind: 'orphaned'; readonly object: BodyObjectMark };

export type BodyObjectEvent = { readonly kind: 'committed' } | { readonly kind: 'failed' } | { readonly kind: 'objectDeleted' };

export type BodyObjectEffect = { readonly kind: 'deleteObject' };

/** An object no post references counts as orphaned only this long after its PUT; any write ends well before. */
export const BODY_SWEEP_GRACE_MS = 60 * 60 * 1000;

const onStaged = (state: Extract<BodyObject, { kind: 'staged' }>, event: BodyObjectEvent): BodyObject => {
  switch (event.kind) {
    case 'committed':
      return { kind: 'committed' };
    case 'failed':
      return { kind: 'orphaned', object: 'requested' };
    case 'objectDeleted':
      return state;
    default: {
      const _exhaustive: never = event;
      return _exhaustive;
    }
  }
};

const onOrphaned = (state: Extract<BodyObject, { kind: 'orphaned' }>, event: BodyObjectEvent): BodyObject => {
  switch (event.kind) {
    case 'committed':
    case 'failed':
      return state;
    case 'objectDeleted':
      return state.object === 'requested' ? { kind: 'orphaned', object: 'done' } : state;
    default: {
      const _exhaustive: never = event;
      return _exhaustive;
    }
  }
};

export const transition = (state: BodyObject, event: BodyObjectEvent): BodyObject => {
  switch (state.kind) {
    case 'staged':
      return onStaged(state, event);
    case 'committed':
      return state;
    case 'orphaned':
      return onOrphaned(state, event);
    default: {
      const _exhaustive: never = state;
      return _exhaustive;
    }
  }
};

export const fx = (state: BodyObject): readonly BodyObjectEffect[] => {
  switch (state.kind) {
    case 'staged':
    case 'committed':
      return [];
    case 'orphaned':
      return state.object === 'requested' ? [{ kind: 'deleteObject' }] : [];
    default: {
      const _exhaustive: never = state;
      return _exhaustive;
    }
  }
};

/** The Cron's view of a listed object: referenced → committed; unreferenced past the grace → orphaned; else still staged. */
export const fromListing = (uploadedAt: EpochMillis, referenced: boolean, now: EpochMillis, graceMs: number = BODY_SWEEP_GRACE_MS): BodyObject => {
  if (referenced) return { kind: 'committed' };
  return now - uploadedAt >= graceMs ? { kind: 'orphaned', object: 'requested' } : { kind: 'staged' };
};
