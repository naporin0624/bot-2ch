import { join } from 'node:path';
import { loadConfigFromFile, type PluginOption } from 'vite';
import { describe, expect, it } from 'vitest';

const namesOf = async (plugins: PluginOption): Promise<readonly string[]> => {
  const plugin = await plugins;
  if (Array.isArray(plugin)) return (await Promise.all(plugin.map(namesOf))).flat();
  return typeof plugin === 'object' && plugin !== null && 'name' in plugin ? [plugin.name] : [];
};

describe('vite.config.ts', () => {
  it('checks the local patches before any other plugin, so that no build and no deploy goes without them', async () => {
    const loaded = await loadConfigFromFile({ command: 'build', mode: 'production' }, join(import.meta.dirname, '../../vite.config.ts'));
    expect((await namesOf(loaded?.config.plugins))[0]).toBe('local-patches');
  });
});
