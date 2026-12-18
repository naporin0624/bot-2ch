import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// The UI component tests import #styled/css from styled-system/, which is generated and gitignored, and the
// panda config reads @bot-2ch/ui's dist. Generate both once when missing (fresh checkout, CI).
const appRoot = join(dirname(fileURLToPath(import.meta.url)), '..');

// oxlint-disable-next-line func-style -- vitest globalSetup default export
export default function ensureStyledSystem(): void {
  const generated: boolean = existsSync(join(appRoot, 'styled-system/css/index.mjs'));
  if (generated) return;
  execFileSync('pnpm', ['run', 'panda:codegen'], { cwd: appRoot, stdio: 'inherit' });
}
