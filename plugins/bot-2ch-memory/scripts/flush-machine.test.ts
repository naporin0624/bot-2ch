import { describe, expect, it } from 'vitest';

import { MAX_ATTEMPTS, MAX_RESOLVES, fx, transition } from './flush-machine.ts';

import type { FlushEffect, FlushEvent, FlushState } from './flush-machine.ts';

const idle: FlushState = { kind: 'idle' };
const claimed: FlushState = { kind: 'claimed', batchID: 'b1', body: 'B', resolves: 1, past: null };
const reclaimed = (resolves: number, reason: 'full' | 'gone' | 'refused'): FlushState => ({ kind: 'claimed', batchID: 'b1', body: 'B', resolves, past: { reason, threadID: 't1' } });
const posting = (attempt: number, resolves = 1): FlushState => ({ kind: 'posting', batchID: 'b1', body: 'B', threadID: 't1', attempt, resolves });
const done: FlushState = { kind: 'done', batchID: 'b1' };
const empty: FlushState = { kind: 'empty' };
const failed: FlushState = { kind: 'failed', batchID: 'b1' };
const refused: FlushState = { kind: 'refused', batchID: 'b1' };

const claimedEvent: FlushEvent = { kind: 'claimed', batchID: 'b1', body: 'B' };
const nothingToClaim: FlushEvent = { kind: 'nothingToClaim' };
const threadResolved: FlushEvent = { kind: 'threadResolved', threadID: 't1' };
const posted: FlushEvent = { kind: 'posted' };
const threadFull: FlushEvent = { kind: 'threadFull' };
const threadGone: FlushEvent = { kind: 'threadGone' };
const threadRefused: FlushEvent = { kind: 'threadRefused' };
const recordRefused: FlushEvent = { kind: 'recordRefused' };
const transientError: FlushEvent = { kind: 'transientError' };
const fatalError: FlushEvent = { kind: 'fatalError' };

describe('transition', () => {
  it.each<[string, FlushState, FlushEvent, FlushState]>([
    ['idle + claimed → claimed with one resolution', idle, claimedEvent, claimed],
    ['idle + nothingToClaim → empty', idle, nothingToClaim, empty],
    ['claimed + threadResolved → posting attempt 1', claimed, threadResolved, posting(1)],
    ['a re-resolved claim keeps its resolutions in posting', reclaimed(2, 'full'), threadResolved, posting(1, 2)],
    ['claimed + transientError → failed', claimed, transientError, failed],
    ['claimed + fatalError → failed', claimed, fatalError, failed],
    ['posting + posted → done', posting(1), posted, done],
    ['posting + threadFull → claimed again, past the full thread', posting(2), threadFull, reclaimed(2, 'full')],
    ['posting + threadGone → claimed again, past the gone thread', posting(3), threadGone, reclaimed(2, 'gone')],
    ['posting + threadRefused → claimed again, past the thread whose rules refuse it', posting(1), threadRefused, reclaimed(2, 'refused')],
    ['posting 1 + transientError → posting 2', posting(1), transientError, posting(2)],
    ['posting 2 + transientError → posting 3', posting(2), transientError, posting(3)],
    ['posting 3 + transientError → failed', posting(3), transientError, failed],
    ['posting + fatalError → failed', posting(1), fatalError, failed],
    ['posting + recordRefused → refused, without another try', posting(1), recordRefused, refused],
    [`posting at ${MAX_RESOLVES - 1} resolutions + threadFull → claimed at ${MAX_RESOLVES}`, posting(1, MAX_RESOLVES - 1), threadFull, reclaimed(MAX_RESOLVES, 'full')],
    [`posting at ${MAX_RESOLVES} resolutions + threadFull → failed`, posting(1, MAX_RESOLVES), threadFull, failed],
    [`posting at ${MAX_RESOLVES} resolutions + threadGone → failed`, posting(1, MAX_RESOLVES), threadGone, failed],
  ])('%s', (_name, state, event, next) => {
    expect(transition(state, event)).toEqual(next);
  });

  const everyEvent = [claimedEvent, nothingToClaim, threadResolved, posted, threadFull, threadGone, threadRefused, recordRefused, transientError, fatalError];
  const accepted: Readonly<Record<FlushState['kind'], readonly FlushEvent['kind'][]>> = {
    idle: ['claimed', 'nothingToClaim'],
    claimed: ['threadResolved', 'transientError', 'fatalError'],
    posting: ['posted', 'threadFull', 'threadGone', 'threadRefused', 'recordRefused', 'transientError', 'fatalError'],
    done: [],
    empty: [],
    failed: [],
    refused: [],
  };
  const states = [idle, claimed, posting(1), done, empty, failed, refused];
  const ignored = states.flatMap((state) => everyEvent.filter((event) => !accepted[state.kind].includes(event.kind)).map((event) => [state, event] as const));

  it.each(ignored)('keeps %o on %o', (state, event) => {
    expect(transition(state, event)).toBe(state);
  });

  it('allows exactly MAX_ATTEMPTS = 3 tries and MAX_RESOLVES = 5 resolutions before failing', () => {
    expect(MAX_ATTEMPTS).toBe(3);
    expect(MAX_RESOLVES).toBe(5);
  });
});

describe('fx', () => {
  it.each<[FlushState, FlushEffect]>([
    [idle, { kind: 'claim' }],
    [claimed, { kind: 'resolveThread', past: null }],
    [reclaimed(2, 'gone'), { kind: 'resolveThread', past: { reason: 'gone', threadID: 't1' } }],
    [posting(2), { kind: 'post', threadID: 't1', body: 'B', idempotencyKey: 'mem-b1' }],
    [failed, { kind: 'restore', batchID: 'b1' }],
    [refused, { kind: 'setAside', batchID: 'b1' }],
    [done, { kind: 'discard', batchID: 'b1' }],
    [empty, { kind: 'none' }],
  ])('%o → %o', (state, effect) => {
    expect(fx(state)).toEqual(effect);
  });
});
