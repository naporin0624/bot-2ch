import { describe, expect, it } from 'vitest';

import { assessPreflight, isBot2chCheckout, parseMiseToml, type PreflightFacts } from './preflight.ts';

const allGood: PreflightFacts = {
  mise: '2026.12.1',
  node: '24.17.0',
  pnpm: '10.21.0',
  wanted: { node: '24.17.0', pnpm: '10.21.0' },
  hasNodeModules: true,
  cfLoggedIn: true,
  missingVars: [],
};

describe('isBot2chCheckout', () => {
  it('accepts the bot-2ch root package with the Worker config', () => {
    expect(isBot2chCheckout({ name: 'bot-2ch' }, true)).toBe(true);
  });

  it.each([
    ['another package name', { name: 'other' }, true],
    ['no Worker config', { name: 'bot-2ch' }, false],
    ['not an object', 'bot-2ch', true],
    ['null', null, true],
    ['no name', {}, true],
  ])('rejects %s', (_label, pkg, hasConfig) => {
    expect(isBot2chCheckout(pkg, hasConfig)).toBe(false);
  });
});

describe('parseMiseToml', () => {
  it('reads the node and pnpm pins', () => {
    const text = '[tools]\njava = "temurin-21"\nnode = "24.17.0"\n"npm:@x/quint" = "0.35.0"\npnpm = "10.21.0"\n';
    expect(parseMiseToml(text)).toEqual({ node: '24.17.0', pnpm: '10.21.0' });
  });

  it('does not take a pin from a longer key', () => {
    expect(parseMiseToml('subnode = "1.0.0"\nnode = "24.0.0"\nxpnpm = "1.0.0"\npnpm = "10.0.0"\n')).toEqual({ node: '24.0.0', pnpm: '10.0.0' });
  });

  it('returns empty strings when a pin is missing', () => {
    expect(parseMiseToml('')).toEqual({ node: '', pnpm: '' });
  });
});

describe('assessPreflight', () => {
  it('says nothing when everything is ready', () => {
    expect(assessPreflight(allGood)).toBeNull();
  });

  it('points at the mise site when mise is missing', () => {
    const text = assessPreflight({ ...allGood, mise: null, node: null, pnpm: null });
    expect(text).toContain('https://mise.jdx.dev');
  });

  it('suggests mise install once for a node and pnpm mismatch', () => {
    const text = assessPreflight({ ...allGood, node: '22.1.0', pnpm: '9.0.0' }) ?? '';
    expect(text).toContain('node 22.1.0');
    expect(text).toContain('24.17.0');
    expect(text).toContain('pnpm 9.0.0');
    expect(text).toContain('10.21.0');
    expect(text.split('mise install').length - 1).toBe(1);
  });

  it('suggests mise install when node is missing', () => {
    const text = assessPreflight({ ...allGood, node: null }) ?? '';
    expect(text).toContain('node が見つかりません');
    expect(text).toContain('mise install');
  });

  it('does not suggest mise install when versions match', () => {
    expect(assessPreflight({ ...allGood, hasNodeModules: false }) ?? '').not.toContain('mise install');
  });

  it('suggests pnpm install when node_modules is missing', () => {
    expect(assessPreflight({ ...allGood, hasNodeModules: false })).toContain('pnpm install');
  });

  it('suggests the login only when cf says it is logged out', () => {
    expect(assessPreflight({ ...allGood, cfLoggedIn: false })).toContain('pnpm exec cf auth login');
    expect(assessPreflight({ ...allGood, cfLoggedIn: null })).toBeNull();
  });

  it('lists the missing variables and points at README step 3', () => {
    const text = assessPreflight({ ...allGood, missingVars: ['BOT2CH_D1_ID', 'BOT2CH_DOMAINS'] }) ?? '';
    expect(text).toContain('BOT2CH_D1_ID, BOT2CH_DOMAINS');
    expect(text).toContain('手順 3');
  });

  it('writes the whole report as a heading, one bullet per problem and the hint', () => {
    const text = assessPreflight({ ...allGood, hasNodeModules: false, cfLoggedIn: false });
    expect(text).toBe(
      [
        'bot-2ch のデプロイ前チェック:',
        '- node_modules がありません。次の 1 手: pnpm install',
        '- cf にログインしていません。次の 1 手: cd apps/web && pnpm exec cf auth login',
        '/bot-2ch-deploy:setup で手順を進められます',
      ].join('\n'),
    );
  });

  it('ends with the setup skill hint', () => {
    expect(assessPreflight({ ...allGood, hasNodeModules: false })).toMatch(/\/bot-2ch-deploy:setup で手順を進められます$/);
  });
});
