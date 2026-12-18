import { describe, expect, it } from 'vitest';
import { type PagingEvent, type PagingState, type RangeRequest, failedRequest, fx, initialPaging, loadingRequest, transition } from './paging';

const forward: RangeRequest = { kind: 'forward', to: 850 };
const backward: RangeRequest = { kind: 'backward', from: 51 };
const latest: RangeRequest = { kind: 'latest' };

const idle: PagingState = { kind: 'idle' };
const loading = (request: RangeRequest, phase: 'requested' | 'inflight', queued?: RangeRequest): PagingState => ({
  kind: 'loading',
  request,
  phase,
  queued: queued === undefined ? { kind: 'none' } : { kind: 'request', request: queued },
});
const requested = (request: RangeRequest, queued?: RangeRequest): PagingState => loading(request, 'requested', queued);
const inflight = (request: RangeRequest, queued?: RangeRequest): PagingState => loading(request, 'inflight', queued);
const failed = (request: RangeRequest): PagingState => ({ kind: 'failed', request });

const press = (request: RangeRequest): PagingEvent => ({ kind: 'requested', request, origin: 'reader' });
const auto = (request: RangeRequest): PagingEvent => ({ kind: 'requested', request, origin: 'auto' });
const ISSUED: PagingEvent = { kind: 'issued' };
const LOADED: PagingEvent = { kind: 'loaded' };
const FAILED: PagingEvent = { kind: 'failed' };

describe('paging transition', () => {
  it.each<[string, PagingState, PagingEvent, PagingState]>([
    ['idle: a press starts a read', idle, press(forward), requested(forward)],
    ['idle: an automatic request starts a read', idle, auto(forward), requested(forward)],
    ['idle: issued is nothing to do', idle, ISSUED, idle],
    ['idle: a stray answer is ignored', idle, LOADED, idle],
    ['idle: a stray failure is ignored', idle, FAILED, idle],
    ['loading: issued marks the fetch as running', requested(forward), ISSUED, inflight(forward)],
    ['loading: issued again changes nothing', inflight(forward), ISSUED, inflight(forward)],
    ['loading: a press waits as the queued request', inflight(forward), press(latest), inflight(forward, latest)],
    ['loading: the newest press replaces the queued one', inflight(forward, backward), press(latest), inflight(forward, latest)],
    ['loading: an automatic request is dropped', inflight(backward), auto(forward), inflight(backward)],
    ['loading: the answer ends the read', inflight(forward), LOADED, idle],
    ['loading: the answer starts the queued request', inflight(forward, latest), LOADED, requested(latest)],
    ['loading: a failure is shown', inflight(forward), FAILED, failed(forward)],
    ['loading: a failure starts the queued request instead', inflight(forward, latest), FAILED, requested(latest)],
    ['failed: a press retries', failed(forward), press(forward), requested(forward)],
    ['failed: a press may ask for another read', failed(forward), press(latest), requested(latest)],
    ['failed: an automatic request does not retry', failed(forward), auto(forward), failed(forward)],
    ['failed: issued is nothing to do', failed(forward), ISSUED, failed(forward)],
    ['failed: a stray answer is ignored', failed(forward), LOADED, failed(forward)],
    ['failed: a stray failure is ignored', failed(forward), FAILED, failed(forward)],
  ])('%s', (_, state, event, next) => {
    expect(transition(state, event)).toEqual(next);
  });

  it('returns the same object when nothing changes', () => {
    const state = inflight(backward);
    expect(transition(state, auto(forward))).toBe(state);
    expect(transition(state, ISSUED)).toBe(state);
  });
});

describe('paging fx', () => {
  it.each<[string, PagingState, ReturnType<typeof fx>]>([
    ['idle', idle, []],
    ['a requested read fetches', requested(backward), [{ kind: 'fetch', request: backward }]],
    ['a running read fetches nothing more', inflight(backward), []],
    ['failed', failed(forward), []],
  ])('%s', (_, state, effects) => {
    expect(fx(state)).toEqual(effects);
  });
});

describe('paging views', () => {
  it('starts idle', () => {
    expect(initialPaging).toEqual(idle);
  });

  it.each<[PagingState, RangeRequest | undefined, RangeRequest | undefined]>([
    [idle, undefined, undefined],
    [requested(forward, latest), forward, undefined],
    [inflight(latest), latest, undefined],
    [failed(backward), undefined, backward],
  ])('loading / failed request of %o', (state, loading, failure) => {
    expect(loadingRequest(state)).toEqual(loading);
    expect(failedRequest(state)).toEqual(failure);
  });
});
