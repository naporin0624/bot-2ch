// Fails when an installed package lacks its patch from patches/. Run: pnpm -s check:patches. The production build
// (apps/web/vite.config.ts) and the push gate run the same check.
import { join } from 'node:path';
import { patchFailure } from './lib/patched-dependencies';

const failure = patchFailure(join(import.meta.dirname, '..'));
if (failure !== undefined) {
  console.error(failure);
  process.exit(1);
}
console.warn('Every local patch is applied.');
