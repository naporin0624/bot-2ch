import { defineConfig } from '@pandacss/dev';
import { botUiPreset } from './src/preset';

export default defineConfig({
  presets: ['@pandacss/preset-panda', botUiPreset],
  preflight: true,
  strictTokens: true,
  include: ['./src/**/*.{ts,tsx}'],
  exclude: ['./src/**/*.test.{ts,tsx}', './src/**/*.browser.test.{ts,tsx}', './src/_test/**'],
  importMap: '#styled',
  outdir: 'styled-system',
  jsxFramework: 'react',
});
