import { UnauthorizedError } from '@bot-2ch/domain/errors';
import { err, ok } from 'neverthrow';
import { describe, expect, it } from 'vitest';
import { DEV_PRINCIPAL, decideAccess, normalizeTeamDomain, principalFromClaims } from './access-decision';

const TEAM = 'https://example.cloudflareaccess.com';
const verifyWith = (token: string) => ({
  kind: 'verify',
  token,
  issuer: TEAM,
  audience: 'aud-1',
  certsURL: `${TEAM}/cdn-cgi/access/certs`,
});

describe('normalizeTeamDomain', () => {
  it.each([
    ['https://example.cloudflareaccess.com', TEAM],
    ['https://example.cloudflareaccess.com/', TEAM],
    ['https://example.cloudflareaccess.com//', TEAM],
    ['  https://example.cloudflareaccess.com  ', TEAM],
    ['example.cloudflareaccess.com', TEAM],
    ['example.cloudflareaccess.com/', TEAM],
    ['http://example.cloudflareaccess.com', undefined],
    ['', undefined],
    ['   ', undefined],
    ['/', undefined],
  ])('%j → %j', (raw, expected) => {
    expect(normalizeTeamDomain(raw)).toBe(expected);
  });
});

describe('decideAccess', () => {
  const production = { environment: 'production', teamDomain: TEAM, aud: 'aud-1' };

  it.each([
    ['development bypasses without a token', { ...production, environment: 'development' }, undefined, { kind: 'bypass', principal: DEV_PRINCIPAL }],
    ['development bypasses even when Access is not configured', { environment: 'development', teamDomain: '', aud: '' }, 'tok', { kind: 'bypass', principal: DEV_PRINCIPAL }],
    ['only the exact string development bypasses', { ...production, environment: 'Development' }, undefined, { kind: 'deny', reason: 'missing-token' }],
    ['a padded development does not bypass', { ...production, environment: ' development' }, 'tok', verifyWith('tok')],
    ['an empty environment is treated as production', { ...production, environment: '' }, 'tok', verifyWith('tok')],
    ['production verifies the token', production, 'tok', verifyWith('tok')],
    ['production without a token is denied', production, undefined, { kind: 'deny', reason: 'missing-token' }],
    ['an empty token is denied', production, '', { kind: 'deny', reason: 'missing-token' }],
    ['a missing team domain is denied', { ...production, teamDomain: '' }, 'tok', { kind: 'deny', reason: 'misconfigured' }],
    ['an http team domain is denied', { ...production, teamDomain: 'http://example.cloudflareaccess.com' }, 'tok', { kind: 'deny', reason: 'misconfigured' }],
    ['a missing AUD is denied', { ...production, aud: '' }, 'tok', { kind: 'deny', reason: 'misconfigured' }],
    ['a blank AUD is denied', { ...production, aud: '  ' }, 'tok', { kind: 'deny', reason: 'misconfigured' }],
    ['misconfiguration wins over a missing token', { ...production, aud: '' }, undefined, { kind: 'deny', reason: 'misconfigured' }],
    ['the AUD is trimmed', { ...production, aud: ' aud-1 ' }, 'tok', verifyWith('tok')],
  ] as const)('%s', (_name, config, token, expected) => {
    expect(decideAccess(config, token)).toEqual(expected);
  });
});

describe('principalFromClaims', () => {
  it.each([
    ['a user token is identified by its email', { sub: 'user-id', email: 'bot@example.com' }, ok('bot@example.com')],
    ['a service token is identified by its client ID', { sub: '', common_name: 'client-id.access' }, ok('client-id.access')],
    ['email wins when both are present', { email: 'bot@example.com', common_name: 'client-id.access' }, ok('bot@example.com')],
    ['an empty email falls back to the client ID', { email: '', common_name: 'client-id.access' }, ok('client-id.access')],
    ['a non-string email falls back to the client ID', { email: 42, common_name: 'client-id.access' }, ok('client-id.access')],
    ['sub alone is not an identity', { sub: 'user-id' }, err(new UnauthorizedError())],
    ['an empty client ID is not an identity', { common_name: '' }, err(new UnauthorizedError())],
    ['a non-string client ID is not an identity', { common_name: ['x'] }, err(new UnauthorizedError())],
    ['no claims', {}, err(new UnauthorizedError())],
  ] as const)('%s', (_name, claims, expected) => {
    expect(principalFromClaims(claims)).toEqual(expected);
  });
});
