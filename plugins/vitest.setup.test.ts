import { realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

const REPO_ROOT = dirname(dirname(fileURLToPath(import.meta.url)));

describe('plugins/vitest.setup.ts', () => {
  it('runs plugin tests in a temp dir, so a path a mutant breaks never lands in the repository', () => {
    const cwd = realpathSync(process.cwd());
    expect(cwd).not.toBe(realpathSync(REPO_ROOT));
    expect(relative(realpathSync(tmpdir()), cwd).split(sep)[0]).toMatch(/^bot2ch-plugin-test-/);
  });
});
