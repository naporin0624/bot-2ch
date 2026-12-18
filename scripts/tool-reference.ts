// Regenerates the MCP tool reference in README.md from the tools/list snapshot (apps/web/src/server/mcp/__snapshots__,
// kept equal to the tool definitions by tools-list.test.ts; refresh it with vitest -u first).
//   pnpm docs:tools           rewrite README.md
//   pnpm docs:tools --check   exit 1 when README.md is stale
import { readFile, writeFile } from 'node:fs/promises';
import tools from '../apps/web/src/server/mcp/__snapshots__/tools-list.json' with { type: 'json' };
import { renderToolReference, replaceBetweenMarkers } from './lib/tool-reference';

const README = new URL('../README.md', import.meta.url);

const current = await readFile(README, 'utf8');
const replacement = replaceBetweenMarkers(current, renderToolReference(tools));

switch (replacement.kind) {
  case 'missing-markers': {
    console.error('README.md has no mcp-tools:start / mcp-tools:end markers (in that order).');
    process.exit(1);
    break;
  }
  case 'replaced': {
    if (replacement.document === current) {
      console.warn('README.md tool reference is up to date.');
    } else if (process.argv.includes('--check')) {
      console.error('README.md tool reference is stale: run `pnpm docs:tools`.');
      process.exit(1);
    } else {
      await writeFile(README, replacement.document);
      console.warn('README.md tool reference updated.');
    }
    break;
  }
  default: {
    const unreachable: never = replacement;
    throw new Error(`unknown replacement ${JSON.stringify(unreachable)}`);
  }
}
