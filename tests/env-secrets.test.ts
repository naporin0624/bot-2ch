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

  it.each(['apps/web/.dev.vars.example', '.env.example', 'README.md'])('allows %s', async (path) => {
    expect((await blockPattern()).test(path)).toBe(false);
  });
});

describe('apps/web/.dev.vars.example', () => {
  // ENVIRONMENT is not a secret: cloudflare.config.ts derives it from the Vite mode, so .dev.vars cannot set it.
  it('holds placeholders for the secrets only', async () => {
    const entries = (await readRoot('apps/web/.dev.vars.example'))
      .split('\n')
      .filter((line) => line.trim() !== '' && !line.startsWith('#'))
      .map((line) => line.split('='));
    expect(entries.map(([name]) => name)).toEqual(['ACCESS_TEAM_DOMAIN', 'ACCESS_AUD', 'TRIP_PEPPER', 'R2_ACCESS_KEY_ID', 'R2_SECRET_ACCESS_KEY']);
    for (const [name, value] of entries) {
      expect(/<[^<>]+>/.test(value ?? ''), `${name}=${value}`).toBe(true);
    }
  });
});
