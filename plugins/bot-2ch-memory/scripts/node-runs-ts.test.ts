import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

const resultPath = fileURLToPath(new URL('./result.ts', import.meta.url));

describe('node runs the plugin scripts without a build', () => {
  it('executes result.ts through type stripping', () => {
    expect(() => execFileSync(process.execPath, [resultPath], { stdio: 'pipe' })).not.toThrow();
  });
});
