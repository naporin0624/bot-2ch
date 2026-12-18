import { describe, expect, it } from 'vitest';
import type { Principal } from './model';
import { rateLimitKey, rateLimitSubject } from './rate-limit-key';
import type { RateLimitScope, RateLimitSubject } from './rate-limit-key';

const ALICE = 'alice@example.com' as Principal;
const BOT = '0123abcd.access' as Principal;

describe('rateLimitSubject: whose bucket a request spends', () => {
  it.each<{ name: string; principal: Principal | undefined; environment: string; expected: RateLimitSubject }>([
    { name: 'a verified user in production', principal: ALICE, environment: 'production', expected: { kind: 'verified', principal: ALICE } },
    { name: 'a service token in production', principal: BOT, environment: 'production', expected: { kind: 'verified', principal: BOT } },
    { name: 'any other environment counts as verified', principal: ALICE, environment: 'staging', expected: { kind: 'verified', principal: ALICE } },
    { name: 'development shares one bucket even with a principal', principal: ALICE, environment: 'development', expected: { kind: 'development' } },
    { name: 'development without a principal', principal: undefined, environment: 'development', expected: { kind: 'development' } },
    { name: 'no principal outside development (cannot pass accessAuth)', principal: undefined, environment: 'production', expected: { kind: 'unverified' } },
    { name: 'an empty principal is no principal', principal: '' as Principal, environment: 'production', expected: { kind: 'unverified' } },
    { name: 'an empty environment is not development', principal: ALICE, environment: '', expected: { kind: 'verified', principal: ALICE } },
  ])('$name', ({ principal, environment, expected }) => {
    expect(rateLimitSubject(principal, environment)).toEqual(expected);
  });
});

describe('rateLimitKey: scope × subject (never unlimited)', () => {
  it.each<{ scope: RateLimitScope; principal: Principal | undefined; environment: string; expected: string }>([
    { scope: 'write', principal: ALICE, environment: 'production', expected: 'write:alice@example.com' },
    { scope: 'ws', principal: ALICE, environment: 'production', expected: 'ws:alice@example.com' },
    { scope: 'search', principal: ALICE, environment: 'production', expected: 'search:alice@example.com' },
    { scope: 'search', principal: BOT, environment: 'production', expected: 'search:0123abcd.access' },
    { scope: 'write', principal: ALICE, environment: 'development', expected: 'write:dev' },
    { scope: 'ws', principal: undefined, environment: 'development', expected: 'ws:dev' },
    { scope: 'search', principal: ALICE, environment: 'development', expected: 'search:dev' },
    { scope: 'write', principal: undefined, environment: 'production', expected: 'write:unverified' },
    { scope: 'ws', principal: undefined, environment: 'production', expected: 'ws:unverified' },
    { scope: 'search', principal: '' as Principal, environment: 'production', expected: 'search:unverified' },
  ])('$scope / $principal / $environment → $expected', ({ scope, principal, environment, expected }) => {
    expect(rateLimitKey(scope, principal, environment)).toBe(expected);
  });
});
