import { cloudflare } from '@cloudflare/vite-plugin';
import { tanstackStart } from '@tanstack/react-start/plugin/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// The Worker config is cloudflare.config.ts. BOT2CH_STATE_DIR moves the local D1 / R2 / DO state away from
// .cloudflare/state (the smoke test uses a throwaway directory).
const stateDir = process.env['BOT2CH_STATE_DIR'];

export default defineConfig({
  plugins: [cloudflare({ viteEnvironment: { name: 'ssr' }, persistState: stateDir === undefined ? true : { path: stateDir } }), tanstackStart(), react()],
});
