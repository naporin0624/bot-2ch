import { describe, expect, it } from 'vitest';
import { smokeAccessHeaders } from './smoke-access';

describe('smokeAccessHeaders', () => {
  it('sends no headers when no service token is set (the local smoke)', () => {
    expect(smokeAccessHeaders({})).toEqual({ kind: 'headers', headers: {} });
  });

  it('treats empty values as unset', () => {
    expect(smokeAccessHeaders({ BOT2CH_SMOKE_CLIENT_ID: '', BOT2CH_SMOKE_CLIENT_SECRET: '' })).toEqual({ kind: 'headers', headers: {} });
  });

  it('sends the service token as the two Access headers when both halves are set', () => {
    expect(smokeAccessHeaders({ BOT2CH_SMOKE_CLIENT_ID: 'id.access', BOT2CH_SMOKE_CLIENT_SECRET: 'secret' })).toEqual({
      kind: 'headers',
      headers: { 'CF-Access-Client-Id': 'id.access', 'CF-Access-Client-Secret': 'secret' },
    });
  });

  it.each([
    [{ BOT2CH_SMOKE_CLIENT_ID: 'id.access' }, 'BOT2CH_SMOKE_CLIENT_SECRET'],
    [{ BOT2CH_SMOKE_CLIENT_ID: 'id.access', BOT2CH_SMOKE_CLIENT_SECRET: '' }, 'BOT2CH_SMOKE_CLIENT_SECRET'],
    [{ BOT2CH_SMOKE_CLIENT_SECRET: 'secret' }, 'BOT2CH_SMOKE_CLIENT_ID'],
    [{ BOT2CH_SMOKE_CLIENT_ID: '', BOT2CH_SMOKE_CLIENT_SECRET: 'secret' }, 'BOT2CH_SMOKE_CLIENT_ID'],
  ])('refuses half a service token (%o → %s missing)', (env, missing) => {
    expect(smokeAccessHeaders(env)).toEqual({ kind: 'incomplete', missing });
  });
});
