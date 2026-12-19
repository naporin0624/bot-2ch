import { describe, expect, it } from 'vitest';

import { MAX_ATTEMPTS, fx, transition } from './flush-machine.ts';

import type { FlushEffect, FlushEvent, FlushState } from './flush-machine.ts';

const idle: FlushState = { kind: 'idle' };
const claimed: FlushState = { kind: 'claimed', batchID: 'b1', body: 'B' };
const posting = (attempt: number): FlushState => ({ kind: 'posting', batchID: 'b1', body: 'B', threadID: 't1', attempt });
const rollover = (attempt: number): FlushState => ({ kind: 'rollover', batchID: 'b1', body: 'B', part: 2, attempt });
const done: FlushState = { kind: 'done', batchID: 'b1' };
const empty: FlushState = { kind: 'empty' };
const failed: FlushState = { kind: 'failed', batchID: 'b1' };

const claimedEvent: FlushEvent = { kind: 'claimed', batchID: 'b1', body: 'B' };
const nothingToClaim: FlushEvent = { kind: 'nothingToClaim' };
const threadResolved: FlushEvent = { kind: 'threadResolved', threadID: 't1' };
const posted: FlushEvent = { kind: 'posted' };
const threadFull: FlushEvent = { kind: 'threadFull', part: 2 };
const transientError: FlushEvent = { kind: 'transientError' };
const fatalError: FlushEvent = { kind: 'fatalError' };

describe('transition', () => {
  it.each<[string, FlushState, FlushEvent, FlushState]>([
    ['idle + claimed → claimed', idle, claimedEvent, claimed],
    ['idle + nothingToClaim → empty', idle, nothingToClaim, empty],
    ['claimed + threadResolved → posting attempt 1', claimed, threadResolved, posting(1)],
    ['claimed + transientError → failed', claimed, transientError, failed],
    ['claimed + fatalError → failed', claimed, fatalError, failed],
    ['posting + posted → done', posting(1), posted, done],
    ['posting + threadFull → rollover attempt 1', posting(2), threadFull, rollover(1)],
    ['posting 1 + transientError → posting 2', posting(1), transientError, posting(2)],
    ['posting 2 + transientError → posting 3', posting(2), transientError, posting(3)],
    ['posting 3 + transientError → failed', posting(3), transientError, failed],
    ['posting + fatalError → failed', posting(1), fatalError, failed],
    ['rollover + posted → done', rollover(1), posted, done],
    ['rollover 1 + transientError → rollover 2', rollover(1), transientError, rollover(2)],
    ['rollover 2 + transientError → rollover 3', rollover(2), transientError, rollover(3)],
    ['rollover 3 + transientError → failed', rollover(3), transientError, failed],
    ['rollover + fatalError → failed', rollover(2), fatalError, failed],
  ])('%s', (_name, state, event, next) => {
    expect(transition(state, event)).toEqual(next);
  });

  const everyEvent = [claimedEvent, nothingToClaim, threadResolved, posted, threadFull, transientError, fatalError];
  const accepted: Readonly<Record<FlushState['kind'], readonly FlushEvent['kind'][]>> = {
    idle: ['claimed', 'nothingToClaim'],
    claimed: ['threadResolved', 'transientError', 'fatalError'],
    posting: ['posted', 'threadFull', 'transientError', 'fatalError'],
    rollover: ['posted', 'transientError', 'fatalError'],
    done: [],
    empty: [],
    failed: [],
  };
  const states = [idle, claimed, posting(1), rollover(1), done, empty, failed];
  const ignored = states.flatMap((state) => everyEvent.filter((event) => !accepted[state.kind].includes(event.kind)).map((event) => [state, event] as const));

  it.each(ignored)('keeps %o on %o', (state, event) => {
    expect(transition(state, event)).toBe(state);
  });

  it('allows exactly MAX_ATTEMPTS = 3 tries before failing', () => {
    expect(MAX_ATTEMPTS).toBe(3);
  });
});

describe('fx', () => {
  it.each<[FlushState, FlushEffect]>([
    [idle, { kind: 'claim' }],
    [claimed, { kind: 'resolveThread' }],
    [posting(2), { kind: 'post', threadID: 't1', body: 'B', idempotencyKey: 'mem-b1' }],
    [rollover(1), { kind: 'createNextPart', part: 2, body: 'B', idempotencyKey: 'mem-b1' }],
    [failed, { kind: 'restore', batchID: 'b1' }],
    [done, { kind: 'discard', batchID: 'b1' }],
    [empty, { kind: 'none' }],
  ])('%o → %o', (state, effect) => {
    expect(fx(state)).toEqual(effect);
  });
});
