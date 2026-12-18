import { describe, expect, it } from 'vitest';
import { BODY_SWEEP_GRACE_MS, fromListing, fx, transition } from './body-object';
import type { BodyObject, BodyObjectEvent } from './body-object';

const staged: BodyObject = { kind: 'staged' };
const committed: BodyObject = { kind: 'committed' };
const requested: BodyObject = { kind: 'orphaned', object: 'requested' };
const done: BodyObject = { kind: 'orphaned', object: 'done' };

const committedEvent: BodyObjectEvent = { kind: 'committed' };
const failed: BodyObjectEvent = { kind: 'failed' };
const objectDeleted: BodyObjectEvent = { kind: 'objectDeleted' };

describe('transition', () => {
  it.each([
    [staged, committedEvent, committed],
    [staged, failed, requested],
    [requested, objectDeleted, done],
  ])('%j + %j → %j', (state, event, next) => {
    expect(transition(state, event)).toEqual(next);
    expect(transition(state, event)).not.toBe(event);
  });

  it.each([
    [staged, objectDeleted],
    [committed, committedEvent],
    [committed, failed],
    [committed, objectDeleted],
    [requested, committedEvent],
    [requested, failed],
    [done, committedEvent],
    [done, failed],
    [done, objectDeleted],
  ])('%j ignores %j (same reference)', (state, event) => {
    expect(transition(state, event)).toBe(state);
  });
});

describe('fx', () => {
  it.each([
    [staged, []],
    [committed, []],
    [requested, [{ kind: 'deleteObject' }]],
    [done, []],
  ])('%j → %j', (state, effects) => {
    expect(fx(state)).toEqual(effects);
  });
});

describe('fromListing', () => {
  const now = 10 * BODY_SWEEP_GRACE_MS;

  it.each([
    [now - BODY_SWEEP_GRACE_MS, true, committed],
    [0, true, committed],
    [now - BODY_SWEEP_GRACE_MS, false, requested],
    [now - BODY_SWEEP_GRACE_MS + 1, false, staged],
    [now, false, staged],
  ])('uploaded %d, referenced %s → %j', (uploadedAt, referenced, state) => {
    expect(fromListing(uploadedAt, referenced, now)).toEqual(state);
  });

  it('takes the grace as an argument', () => {
    expect(fromListing(5, false, 10, 5)).toEqual(requested);
    expect(fromListing(6, false, 10, 5)).toEqual(staged);
  });

  it('waits an hour by default', () => {
    expect(BODY_SWEEP_GRACE_MS).toBe(3_600_000);
  });
});
