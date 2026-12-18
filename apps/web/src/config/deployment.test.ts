import { describe, expect, it } from 'vitest';

import { environmentForMode, LOCAL_D1_ID, readDeployment } from './deployment';

describe('readDeployment', () => {
  it('falls back to the generic names and the local D1 id when nothing is set', () => {
    expect(readDeployment({})).toEqual({
      d1: { name: 'bot-2ch', id: LOCAL_D1_ID },
      filesBucket: 'bot-2ch-files',
      bodiesBucket: 'bot-2ch-bodies',
      domains: [],
      adminPrincipals: '',
      rateLimitNamespaces: { write: '1001', websocket: '1002', search: '1003' },
      r2AccountID: '',
    });
  });

  it('treats empty strings like unset values (unset CI secrets expand to "")', () => {
    expect(
      readDeployment({
        BOT2CH_D1_ID: '',
        BOT2CH_FILES_BUCKET: '',
        BOT2CH_BODIES_BUCKET: '',
        BOT2CH_DOMAINS: '',
        BOT2CH_ADMIN_PRINCIPALS: '',
        BOT2CH_RATE_LIMITER_NAMESPACE: '',
        BOT2CH_WS_RATE_LIMITER_NAMESPACE: '',
        BOT2CH_SEARCH_RATE_LIMITER_NAMESPACE: '',
        BOT2CH_R2_ACCOUNT_ID: '',
        CLOUDFLARE_ACCOUNT_ID: '',
      }),
    ).toEqual(readDeployment({}));
  });

  it('reads every deployment value from the environment', () => {
    expect(
      readDeployment({
        BOT2CH_D1_ID: 'd1-id',
        BOT2CH_FILES_BUCKET: 'files',
        BOT2CH_BODIES_BUCKET: 'bodies',
        BOT2CH_DOMAINS: 'bbs.example.com',
        BOT2CH_ADMIN_PRINCIPALS: 'a@example.com,b@example.com',
        BOT2CH_RATE_LIMITER_NAMESPACE: '2001',
        BOT2CH_WS_RATE_LIMITER_NAMESPACE: '2002',
        BOT2CH_SEARCH_RATE_LIMITER_NAMESPACE: '2003',
        BOT2CH_R2_ACCOUNT_ID: 'r2-account',
        CLOUDFLARE_ACCOUNT_ID: 'deploy-account',
      }),
    ).toEqual({
      d1: { name: 'bot-2ch', id: 'd1-id' },
      filesBucket: 'files',
      bodiesBucket: 'bodies',
      domains: ['bbs.example.com'],
      adminPrincipals: 'a@example.com,b@example.com',
      rateLimitNamespaces: { write: '2001', websocket: '2002', search: '2003' },
      r2AccountID: 'r2-account',
    });
  });

  it('takes the R2 account from the deploy account when BOT2CH_R2_ACCOUNT_ID is unset', () => {
    expect(readDeployment({ CLOUDFLARE_ACCOUNT_ID: 'deploy-account' }).r2AccountID).toBe('deploy-account');
  });

  it('splits domains on commas and drops blanks', () => {
    expect(readDeployment({ BOT2CH_DOMAINS: ' a.example.com , ,b.example.com,' }).domains).toEqual(['a.example.com', 'b.example.com']);
  });
});

describe('LOCAL_D1_ID', () => {
  // `cf d1 migrations apply --local` accepts only a UUID v4 (or 32 hex), and the local database is keyed by the id.
  it('is a UUID v4 so the local migrations can address it', () => {
    expect(LOCAL_D1_ID).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  });
});

describe('environmentForMode', () => {
  it('is development only in the development mode', () => {
    expect(environmentForMode('development')).toBe('development');
  });

  it.each([['production'], ['staging'], ['test'], [undefined]])('fails closed to production for %s', (mode) => {
    expect(environmentForMode(mode)).toBe('production');
  });
});
