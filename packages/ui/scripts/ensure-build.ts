import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// The root `vitest run` (and the pre-push hook) does not build this package, but its tests
// read dist/ and import #styled/css from styled-system/, both gitignored. Build once when missing.
const packageRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const outputs = ['dist/panda.buildinfo.json', 'styled-system/css/index.mjs'];

export default function ensureBuild(): void {
  if (outputs.every((output) => existsSync(join(packageRoot, output)))) return;
  execFileSync('pnpm', ['run', 'build'], { cwd: packageRoot, stdio: 'inherit' });
}
