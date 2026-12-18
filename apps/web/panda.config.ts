import { defineConfig } from '@pandacss/dev';
import { botUiPreset } from '@bot-2ch/ui/preset';

export default defineConfig({
  // preset-panda must stay first: listing presets drops Panda's implicit default.
  presets: ['@pandacss/preset-panda', botUiPreset],
  preflight: true,
  strictTokens: true,
  include: ['./src/**/*.{ts,tsx}', './node_modules/@bot-2ch/ui/dist/panda.buildinfo.json'],
  exclude: ['./src/**/*.test.{ts,tsx}'],
  importMap: '#styled',
  outdir: 'styled-system',
  jsxFramework: 'react',
  // The thread view holds the reader's place itself (follow.ts); native scroll anchoring would shift it twice.
  globalCss: { 'html:has([data-scroll-anchoring="manual"])': { overflowAnchor: 'none' } },
});
