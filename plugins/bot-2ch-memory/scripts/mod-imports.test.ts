import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

const SCRIPTS = dirname(fileURLToPath(import.meta.url));

const MOD = '../hooks/mod.ts';

// What mod.ts imports: the logic that sees only the Platform port. Node-only files (platform-node, hook, flush-child, login) are not here.
const CORE = [
  'access-token.ts',
  'approvals.ts',
  'approve-key.ts',
  'checkout-git.ts',
  'checkout.ts',
  'config.ts',
  'cursor.ts',
  'digest.ts',
  'events.ts',
  'flush-batches.ts',
  'flush-machine.ts',
  'flush.ts',
  'http-reply.ts',
  'identity.ts',
  'last-flush.ts',
  'mcp.ts',
  'mod-events.ts',
  'mod-flush.ts',
  'mod-gate.ts',
  'mod-memory.ts',
  'mod-summarize.ts',
  'oauth-flow.ts',
  'oauth-store.ts',
  'path.ts',
  'platform-mod.ts',
  'portal-call.ts',
  'portal-session.ts',
  'project-cache.ts',
  'project.ts',
  'recall-budget.ts',
  'recall-context.ts',
  'recall.ts',
  'redact.ts',
  'request-notes.ts',
  'result.ts',
  'runtime.ts',
  'session-start.ts',
  'sha256.ts',
  'spool.ts',
  'summarize.ts',
  'terminal-text.ts',
  'thread.ts',
  'values.ts',
];

// A declaration that only brings in types is erased before the module runs.
const RUNTIME_IMPORT = /^\s*(?:import|export)\s+(?!type\s)(?:[^'";]*?\s+from\s+)?['"]([^'"]+)['"]/gm;

const importsOf = (source: string): readonly string[] => Array.from(source.matchAll(RUNTIME_IMPORT), (match) => match[1] ?? '');

const isLocal = (specifier: string): boolean => specifier.startsWith('./') || specifier.startsWith('../scripts/');

const fileOf = (specifier: string): string => specifier.replace(/^(?:\.\.\/scripts|\.)\//, '');

/** Every file the core reaches at run time, the core included. */
const reachable = (pending: readonly string[], seen: ReadonlySet<string>): ReadonlySet<string> => {
  const [file, ...rest] = pending;
  if (file === undefined) return seen;
  if (seen.has(file)) return reachable(rest, seen);
  const next = importsOf(readFileSync(join(SCRIPTS, file), 'utf8'))
    .filter(isLocal)
    .map(fileOf);
  return reachable([...rest, ...next], new Set([...seen, file]));
};

const FILES = [...reachable([MOD], new Set())].filter((file) => file !== MOD).sort();

const sourceOf = (file: string): string => readFileSync(join(SCRIPTS, file), 'utf8');

describe('the files a mod loads', () => {
  it('reach no file outside the core', () => {
    expect(FILES).toEqual([...CORE].sort());
  });

  it('import nothing but each other: no node:* and no package', () => {
    const outside = [MOD, ...FILES].flatMap((file) => importsOf(sourceOf(file)).flatMap((specifier) => (isLocal(specifier) ? [] : [`${file}: ${specifier}`])));
    expect(outside).toEqual([]);
  });

  it('use none of the Node globals a mod does not have', () => {
    const globals = [MOD, ...FILES].flatMap((file) => Array.from(sourceOf(file).matchAll(/(?<![.\w])(?:process\.[A-Za-z_]|Buffer\b|require\(|__dirname)/g), (match) => `${file}: ${match[0]}`));
    expect(globals).toEqual([]);
  });
});

describe('importsOf', () => {
  it('reads value imports and re-exports, and skips the type-only ones', () => {
    const source = [
      "import { a } from './a.ts';",
      "import { b, type B } from './b.ts';",
      "import type { C } from './c.ts';",
      "import * as d from 'node:d';",
      "import './e.ts';",
      "export { f } from './f.ts';",
      "export type { G } from './g.ts';",
      'import {',
      '  h,',
      "} from './h.ts';",
    ].join('\n');
    expect(importsOf(source)).toEqual(['./a.ts', './b.ts', 'node:d', './e.ts', './f.ts', './h.ts']);
  });
});
