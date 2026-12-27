import { cloudflare } from '@cloudflare/vite-plugin';
import { defineConfig } from 'vite';

export default defineConfig({
  root: import.meta.dirname,
  plugins: [cloudflare({ persistState: { path: process.env['CONTEXT_EVAL_STATE_DIR'] ?? '.cloudflare/state' }, inspectorPort: false, types: { generate: false } })],
});
