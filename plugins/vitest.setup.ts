import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';

import { afterAll, expect } from 'vitest';

// Mutants turn path strings into "xyzzy" or "": a relative path then lands in the cwd, so plugin tests run in a temp dir.
const PLUGINS_DIR = join(process.cwd(), 'plugins') + sep;

const isolate = (): void => {
  const home = process.cwd();
  const dir = mkdtempSync(join(tmpdir(), 'bot2ch-plugin-test-'));
  process.chdir(dir);
  afterAll(() => {
    process.chdir(home);
    rmSync(dir, { recursive: true, force: true });
  });
};

if ((expect.getState().testPath ?? '').startsWith(PLUGINS_DIR)) isolate();
