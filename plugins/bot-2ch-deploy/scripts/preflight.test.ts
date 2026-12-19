import { describe, expect, it } from 'vitest';

import { assessPreflight, isBot2chCheckout, parseMiseToml, type PreflightFacts } from './preflight.ts';

const allGood: PreflightFacts = {
  miseOnPATH: true,
  node: '24.17.0',
  wantedNode: '24.17.0',
  hasNodeModules: true,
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

  it('points at the mise site when mise is not on the PATH', () => {
    expect(assessPreflight({ ...allGood, miseOnPATH: false })).toContain('https://mise.jdx.dev');
  });

  it('names the node that runs and the one mise.toml wants, with the commands to run', () => {
    const text = assessPreflight({ ...allGood, node: '22.1.0' }) ?? '';
    expect(text).toContain('node 22.1.0');
    expect(text).toContain('24.17.0');
    expect(text).toContain('mise trust && mise install');
  });

  it('does not suggest mise install when node matches', () => {
    expect(assessPreflight({ ...allGood, hasNodeModules: false }) ?? '').not.toContain('mise trust && mise install\n');
  });

  it('prints the exact install commands when node_modules is missing, and runs nothing', () => {
    expect(assessPreflight({ ...allGood, hasNodeModules: false })).toContain('mise trust && mise install && pnpm install');
  });

  it('lists the missing variables and points at README step 3', () => {
    const text = assessPreflight({ ...allGood, missingVars: ['BOT2CH_D1_ID', 'BOT2CH_DOMAINS'] }) ?? '';
    expect(text).toContain('BOT2CH_D1_ID, BOT2CH_DOMAINS');
    expect(text).toContain('手順 3');
  });

  it('writes the whole report as a heading, one bullet per problem and the hint', () => {
    expect(assessPreflight({ ...allGood, node: '22.1.0', hasNodeModules: false })).toBe(
      [
        'bot-2ch のデプロイ前チェック:',
        '- node 22.1.0 は mise.toml の 24.17.0 と違います。次の 1 手: mise trust && mise install',
        '- node_modules がありません。次の 1 手: mise trust && mise install && pnpm install',
        '/bot-2ch-deploy:setup で手順を進められます',
      ].join('\n'),
    );
  });

  it('does not judge node when mise.toml pins none', () => {
    expect(assessPreflight({ ...allGood, wantedNode: '' })).toBeNull();
  });
});
