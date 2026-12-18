import { defineConfig } from 'tsdown';

export default defineConfig({
  entry: { preset: 'src/preset.ts', '*': 'src/*/index.tsx' },
  format: 'esm',
  platform: 'browser',
  dts: true,
  deps: { alwaysBundle: [/^#styled\//] },
  exports: { customExports: { './panda.buildinfo.json': './dist/panda.buildinfo.json' } },
});
