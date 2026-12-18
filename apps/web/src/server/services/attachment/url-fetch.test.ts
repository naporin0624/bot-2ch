import { describe, expect, it } from 'vitest';
import { fx, MAX_REDIRECTS, start, transition } from './url-fetch';
import type { UrlFetch, UrlFetchEvent } from './url-fetch';

const url = new URL('https://example.com/a/b.png');
const body = new ReadableStream<Uint8Array>();
const checking: UrlFetch = { kind: 'checking', url, redirects: 1 };
const fetching: UrlFetch = { kind: 'fetching', url, redirects: 1 };
const fetched: UrlFetch = { kind: 'fetched', length: 3, body };
const failed: UrlFetch = { kind: 'failed', failure: { kind: 'unsafe' } };

const safe: UrlFetchEvent = { kind: 'checked', verdict: 'safe' };
const unsafe: UrlFetchEvent = { kind: 'checked', verdict: 'unsafe' };
const unresolved: UrlFetchEvent = { kind: 'checked', verdict: 'unresolved' };
const responded = (response: Extract<UrlFetchEvent, { kind: 'responded' }>['response']): UrlFetchEvent => ({ kind: 'responded', response });
const MAX = 10;

describe('start', () => {
  it('checks the first URL with no redirects', () => {
    expect(start(url)).toEqual({ kind: 'checking', url, redirects: 0 });
  });
});

describe('transition', () => {
  it.each([
    ['checking + safe → fetching', checking, safe, fetching],
    ['checking + unsafe → failed', checking, unsafe, { kind: 'failed', failure: { kind: 'unsafe' } }],
    ['checking + unresolved → failed apart from unsafe', checking, unresolved, { kind: 'failed', failure: { kind: 'unresolved' } }],
    ['ok within the cap → fetched', fetching, responded({ kind: 'ok', length: MAX, body }), { kind: 'fetched', length: MAX, body }],
    ['ok of unknown length → fetched', fetching, responded({ kind: 'ok', length: undefined, body }), { kind: 'fetched', length: undefined, body }],
    ['ok over the cap → tooLarge', fetching, responded({ kind: 'ok', length: MAX + 1, body }), { kind: 'failed', failure: { kind: 'tooLarge', bytes: MAX + 1 } }],
    ['relative redirect → checking the resolved URL', fetching, responded({ kind: 'redirect', location: '../c.png' }), { kind: 'checking', url: new URL('https://example.com/c.png'), redirects: 2 }],
    ['absolute redirect → checking', fetching, responded({ kind: 'redirect', location: 'http://10.0.0.1/' }), { kind: 'checking', url: new URL('http://10.0.0.1/'), redirects: 2 }],
    ['unparsable redirect → error', fetching, responded({ kind: 'redirect', location: 'https://[::1' }), { kind: 'failed', failure: { kind: 'error' } }],
    ['error → failed', fetching, responded({ kind: 'error' }), { kind: 'failed', failure: { kind: 'error' } }],
  ] as const)('%s', (_name, state, event, next) => {
    expect(transition(state, event, MAX)).toEqual(next);
  });

  it('stops after MAX_REDIRECTS redirects', () => {
    const last: UrlFetch = { kind: 'fetching', url, redirects: MAX_REDIRECTS };
    const before: UrlFetch = { kind: 'fetching', url, redirects: MAX_REDIRECTS - 1 };

    expect(transition(last, responded({ kind: 'redirect', location: '/x' }), MAX)).toEqual({ kind: 'failed', failure: { kind: 'tooManyRedirects' } });
    expect(transition(before, responded({ kind: 'redirect', location: '/x' }), MAX)).toEqual({ kind: 'checking', url: new URL('https://example.com/x'), redirects: MAX_REDIRECTS });
    expect(MAX_REDIRECTS).toBe(3);
  });

  it.each([
    [checking, responded({ kind: 'error' })],
    [fetching, safe],
    [fetching, unresolved],
    [fetched, safe],
    [fetched, responded({ kind: 'error' })],
    [failed, safe],
    [failed, responded({ kind: 'error' })],
  ])('%j ignores %j', (state, event) => {
    expect(transition(state, event, MAX)).toBe(state);
  });
});

describe('fx', () => {
  it.each([
    [checking, [{ kind: 'check', url }]],
    [fetching, [{ kind: 'request', url }]],
    [fetched, []],
    [failed, []],
  ])('%j → %j', (state, effects) => {
    expect(fx(state)).toEqual(effects);
  });
});
