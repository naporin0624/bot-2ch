import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';

const readRoot = async (name: string): Promise<string> => readFile(new URL(`../${name}`, import.meta.url), 'utf8');

/** The `pattern:` of the hookify rule (hookify matches it with Python's re.search; this subset reads the same in JS). */
const blockPattern = async (): Promise<RegExp> => {
  const rule = await readRoot('.claude/hookify.block-env-secrets.local.md');
  const pattern = /^\s*pattern:\s*(.+)$/m.exec(rule)?.[1];
  if (pattern === undefined) throw new Error('block-env-secrets has no pattern');
  return new RegExp(pattern);
};

describe('hookify block-env-secrets', () => {
  it.each(['.env', '.env.local', 'apps/web/.env.production', '.dev.vars', 'apps/web/.dev.vars', 'apps/web/.dev.vars.production', '.envrc', '.env.example.bak'])('blocks %s', async (path) => {
    expect((await blockPattern()).test(path)).toBe(true);
  });

  it.each(['apps/web/.dev.vars.example', '.env.example', 'README.md', 'apps/web/wrangler.local.jsonc.example'])('allows %s', async (path) => {
    expect((await blockPattern()).test(path)).toBe(false);
  });
});

describe('apps/web/.dev.vars.example', () => {
  it('holds placeholders only (plus the development switch)', async () => {
    const entries = (await readRoot('apps/web/.dev.vars.example'))
      .split('\n')
      .filter((line) => line.trim() !== '' && !line.startsWith('#'))
      .map((line) => line.split('='));
    expect(entries.map(([name]) => name)).toEqual(['ENVIRONMENT', 'ACCESS_TEAM_DOMAIN', 'ACCESS_AUD', 'TRIP_PEPPER']);
    for (const [name, value] of entries) {
      expect(name === 'ENVIRONMENT' ? value === 'development' : /<[^<>]+>/.test(value ?? ''), `${name}=${value}`).toBe(true);
    }
  });
});
