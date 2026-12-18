import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import tools from '../apps/web/src/server/mcp/__snapshots__/tools-list.json' with { type: 'json' };
import { renderToolReference, replaceBetweenMarkers } from './lib/tool-reference';

// The README's tool reference is generated from the reviewed tools/list snapshot, which tools-list.test.ts keeps
// equal to the live tool definitions.
describe('README MCP tool reference', () => {
  it('matches the tool definitions (run `pnpm docs:tools` after changing a tool)', async () => {
    const readme = await readFile(new URL('../README.md', import.meta.url), 'utf8');
    const block = renderToolReference(tools);
    expect(replaceBetweenMarkers(readme, block)).toEqual({ kind: 'replaced', document: readme });
  });
});
