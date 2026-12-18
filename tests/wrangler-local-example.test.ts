import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';

// wrangler.local.jsonc replaces wrangler.jsonc (it does not merge), so the example must carry every key and binding.

/** The configs hold only whole-line `//` comments. */
const readJsonc = async (name: string): Promise<Record<string, unknown>> => {
  const text = await readFile(new URL(`../apps/web/${name}`, import.meta.url), 'utf8');
  return JSON.parse(text.replace(/^\s*\/\/.*$/gm, '')) as Record<string, unknown>;
};

/** Every binding name of a config, by kind. */
const bindings = (config: Record<string, unknown>) => {
  const list = (key: string, field: string): readonly unknown[] => (Array.isArray(config[key]) ? (config[key] as readonly Record<string, unknown>[]).map((entry) => entry[field]) : []);
  const durable = config['durable_objects'] as { readonly bindings?: readonly { readonly name: string }[] } | undefined;
  return {
    d1: list('d1_databases', 'binding'),
    r2: list('r2_buckets', 'binding'),
    ratelimits: list('ratelimits', 'name'),
    durableObjects: (durable?.bindings ?? []).map((binding) => binding.name),
    vars: Object.keys((config['vars'] as Record<string, unknown> | undefined) ?? {}),
  };
};

describe('apps/web/wrangler.local.jsonc.example', () => {
  it('has every top-level key of wrangler.jsonc', async () => {
    const [generic, example] = [await readJsonc('wrangler.jsonc'), await readJsonc('wrangler.local.jsonc.example')];
    expect(Object.keys(generic).filter((key) => !(key in example))).toEqual([]);
  });

  it('keeps every binding, var and the cron of wrangler.jsonc', async () => {
    const [generic, example] = [await readJsonc('wrangler.jsonc'), await readJsonc('wrangler.local.jsonc.example')];
    expect(bindings(example)).toEqual(bindings(generic));
    expect(example['triggers']).toEqual(generic['triggers']);
  });
});
