import { join } from 'node:path';
import { cloudflare } from '@cloudflare/vite-plugin';
import { tanstackStart } from '@tanstack/react-start/plugin/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
import { localPatches } from '../../scripts/lib/patched-dependencies';

// The Worker config is cloudflare.config.ts. BOT2CH_STATE_DIR moves the local D1 / R2 / DO state away from
// .cloudflare/state (the smoke test uses a throwaway directory).
const stateDir = process.env['BOT2CH_STATE_DIR'];

export default defineConfig({
  // localPatches is here and not in the build script, because `cf deploy` runs vite build itself.
  plugins: [
    localPatches(join(import.meta.dirname, '../..')),
    cloudflare({ viteEnvironment: { name: 'ssr' }, persistState: stateDir === undefined ? true : { path: stateDir } }),
    tanstackStart(),
    react(),
  ],
});
