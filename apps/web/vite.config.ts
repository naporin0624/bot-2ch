import { cloudflare } from '@cloudflare/vite-plugin';
import { tanstackStart } from '@tanstack/react-start/plugin/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// WRANGLER_CONFIG picks a deployment config (e.g. the gitignored wrangler.local.jsonc); the build
// writes it into dist/, which `wrangler deploy` then uses.
export default defineConfig({
  plugins: [cloudflare({ configPath: process.env['WRANGLER_CONFIG'] ?? 'wrangler.jsonc', viteEnvironment: { name: 'ssr' } }), tanstackStart(), react()],
});
