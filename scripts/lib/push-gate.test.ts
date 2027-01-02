import { describe, expect, it } from 'vitest';
import type { Pushed } from './pre-push';
import { GATE_STEPS, failureHint, gatePlan, gateSteps, stepCommand, toolchainOf, type GatePlan, type GateStep, type Toolchain } from './push-gate';

describe('gateSteps: what the push gate runs for the changed paths', () => {
  it.each<{ name: string; changed: readonly string[]; expected: readonly GateStep[] }>([
    { name: 'nothing changed', changed: [], expected: [] },
    { name: 'a doc only', changed: ['docs/notes.md'], expected: ['patches', 'lint', 'deployment-values'] },
    {
      name: 'a domain function',
      changed: ['packages/domain/src/trip.ts'],
      expected: ['patches', 'typecheck', 'lint', 'related-tests', 'deployment-values', 'workers'],
    },
    {
      name: 'a server service',
      changed: ['apps/web/src/server/services/post/index.ts'],
      expected: ['patches', 'typecheck', 'lint', 'related-tests', 'deployment-values', 'workers', 'smoke'],
    },
    {
      name: 'a migration',
      changed: ['apps/web/src/db/migrations/0009_x.sql'],
      expected: ['patches', 'lint', 'deployment-values', 'workers', 'smoke'],
    },
    {
      name: 'a thread view component',
      changed: ['apps/web/src/features/thread/thread-view/index.tsx'],
      expected: ['patches', 'typecheck', 'lint', 'related-tests', 'deployment-values', 'web-browser'],
    },
    {
      name: 'a ui fence renderer',
      changed: ['apps/web/src/ui-spec/registry.tsx'],
      expected: ['patches', 'typecheck', 'lint', 'related-tests', 'deployment-values', 'smoke', 'web-browser'],
    },
    {
      name: 'a ui kind',
      changed: ['packages/domain/src/ui-spec/kinds/line.ts'],
      expected: ['patches', 'typecheck', 'lint', 'related-tests', 'deployment-values', 'workers', 'smoke'],
    },
    {
      name: 'the markdown a ui fence is drawn in',
      changed: ['apps/web/src/features/markdown/post-markdown/index.tsx'],
      expected: ['patches', 'typecheck', 'lint', 'related-tests', 'deployment-values', 'smoke', 'web-browser'],
    },
    { name: 'the smoke itself', changed: ['scripts/smoke/run.sh'], expected: ['patches', 'lint', 'deployment-values', 'smoke'] },
    {
      name: 'the realtime client (server and browser both read it)',
      changed: ['apps/web/src/realtime/stream-driver.ts'],
      expected: ['patches', 'typecheck', 'lint', 'related-tests', 'deployment-values', 'workers', 'web-browser'],
    },
    {
      name: 'a design-system component',
      changed: ['packages/ui/src/dialog/index.tsx'],
      expected: ['patches', 'typecheck', 'lint', 'related-tests', 'deployment-values', 'smoke', 'ui-browser', 'web-browser'],
    },
    { name: 'the script that runs the specs', changed: ['scripts/spec-run.ts'], expected: ['patches', 'typecheck', 'lint', 'related-tests', 'deployment-values', 'spec'] },
    { name: 'the tool versions', changed: ['mise.toml'], expected: ['patches', 'lint', 'deployment-values', 'spec'] },
    { name: 'a quint spec', changed: ['specs/thread-follow.qnt'], expected: ['patches', 'lint', 'deployment-values', 'spec'] },
    {
      name: 'an MCP tool definition',
      changed: ['apps/web/src/server/mcp/tools/posts.ts'],
      expected: ['patches', 'typecheck', 'lint', 'related-tests', 'deployment-values', 'docs-tools', 'workers', 'smoke'],
    },
    { name: 'the MCP tool reference', changed: ['docs/mcp-tools.md'], expected: ['patches', 'lint', 'deployment-values', 'docs-tools'] },
    { name: 'the README', changed: ['README.md'], expected: ['patches', 'lint', 'deployment-values'] },
    {
      name: 'the memory plugin code (its mod runs under claude plugin test)',
      changed: ['plugins/bot-2ch-memory/scripts/platform-mod.ts'],
      expected: ['patches', 'typecheck', 'lint', 'related-tests', 'deployment-values', 'plugin-mod'],
    },
    { name: 'the memory plugin kit test', changed: ['plugins/bot-2ch-memory/hooks/mod.test.tsx'], expected: ['patches', 'typecheck', 'lint', 'related-tests', 'deployment-values', 'plugin-mod'] },
    { name: 'the script that stages the kit test', changed: ['scripts/plugin-test.ts'], expected: ['patches', 'typecheck', 'lint', 'related-tests', 'deployment-values', 'plugin-mod'] },
    { name: 'another plugin', changed: ['plugins/bot-2ch-deploy/hooks/hook.ts'], expected: ['patches', 'typecheck', 'lint', 'related-tests', 'deployment-values'] },
    { name: 'a path that only shares the memory plugin name', changed: ['plugins/bot-2ch-memory-extra/a.ts'], expected: ['patches', 'typecheck', 'lint', 'related-tests', 'deployment-values'] },
    {
      name: 'the Worker config',
      changed: ['apps/web/cloudflare.config.ts'],
      expected: ['patches', 'typecheck', 'lint', 'related-tests', 'deployment-values', 'smoke'],
    },
    ...['apps/web/src/server.ts', 'apps/web/src/router.tsx', 'apps/web/src/config/deployment.ts', 'apps/web/vite.config.ts'].map((path) => ({
      name: `${path} (only the smoke runs it as deployed)`,
      changed: [path],
      expected: ['patches', 'typecheck', 'lint', 'related-tests', 'deployment-values', 'smoke'] as const,
    })),
    ...['apps/web/public/favicon.ico', 'apps/web/public/favicon.svg', 'apps/web/public/manifest.webmanifest', 'apps/web/public/offline.html'].map((path) => ({
      name: `${path} (only the smoke fetches it as served)`,
      changed: [path],
      expected: ['patches', 'lint', 'deployment-values', 'smoke'] as const,
    })),
    ...['apps/web/public/sw.js', 'apps/web/package.json'].map((path) => ({
      name: `${path} (only the smoke serves it, or builds with it)`,
      changed: [path],
      expected: ['patches', 'typecheck', 'lint', 'related-tests', 'deployment-values', 'smoke'] as const,
    })),
    ...['apps/web/src/features/api/server-fetch.ts', 'apps/web/src/features/api/api-fetch.ts', 'apps/web/src/features/route/csp-nonce.ts', 'apps/web/src/routes/__root.tsx'].map((path) => ({
      name: `${path} (only the smoke renders a page through it in the Worker)`,
      changed: [path],
      expected: ['patches', 'typecheck', 'lint', 'related-tests', 'deployment-values', 'smoke', 'web-browser'] as const,
    })),
    ...['apps/web/panda.config.ts', 'apps/web/postcss.config.cjs'].map((path) => ({
      name: `${path} (every page's CSS is built with it)`,
      changed: [path],
      expected: ['patches', 'typecheck', 'lint', 'related-tests', 'deployment-values', 'smoke', 'web-browser'] as const,
    })),
    { name: 'the stylesheet every page links', changed: ['apps/web/src/styles.css'], expected: ['patches', 'lint', 'deployment-values', 'smoke', 'web-browser'] },
    { name: 'an app icon (the smoke does not fetch it)', changed: ['apps/web/public/icons/icon-192.png'], expected: ['patches', 'lint', 'deployment-values'] },
    {
      name: 'a test beside the SSR fetch',
      changed: ['apps/web/src/features/api/server-fetch.test.ts'],
      expected: ['patches', 'typecheck', 'lint', 'related-tests', 'deployment-values', 'web-browser'],
    },
    { name: 'a test beside the router', changed: ['apps/web/src/router.test.ts'], expected: ['patches', 'typecheck', 'lint', 'related-tests', 'deployment-values'] },
    {
      name: 'a lockfile',
      changed: ['pnpm-lock.yaml'],
      expected: ['patches', 'typecheck', 'lint', 'related-tests', 'deployment-values', 'workers', 'smoke', 'ui-browser', 'web-browser'],
    },
  ])('$name', ({ changed, expected }) => {
    expect(gateSteps(changed, ['specs/thread-follow.qnt'])).toEqual(expected);
  });

  it('leaves the spec step out when no spec is to run, as after deleting one: without a file it would run them all', () => {
    expect(gateSteps(['specs/gone.qnt'], [])).toEqual(['patches', 'lint', 'deployment-values']);
  });

  it.each([['tools/a.ts'], ['tools/a.mts'], ['tools/a.cts'], ['tools/a.tsx'], ['tools/a.js'], ['tools/a.mjs'], ['tools/a.jsx'], ['tools/a.json'], ['tools/a.yml'], ['tools/a.yaml']])(
    'treats %s as code',
    (path) => {
      expect(gateSteps([path], [])).toEqual(['patches', 'typecheck', 'lint', 'related-tests', 'deployment-values']);
    },
  );

  it.each([['tools/a.ts.orig'], ['tools/a.xts'], ['tools/a.jsonl'], ['tools/a.md']])('does not treat %s as code', (path) => {
    expect(gateSteps([path], [])).toEqual(['patches', 'lint', 'deployment-values']);
  });

  it('runs each step once however many paths ask for it', () => {
    expect(gateSteps(['apps/web/src/server/a.ts', 'apps/web/src/server/b.ts', 'packages/domain/src/c.ts'], [])).toEqual([
      'patches',
      'typecheck',
      'lint',
      'related-tests',
      'deployment-values',
      'workers',
      'smoke',
    ]);
  });
});

describe('stepCommand: the command each step runs', () => {
  it.each<{ step: GateStep; expected: readonly string[] }>([
    { step: 'patches', expected: ['pnpm', '-s', 'check:patches'] },
    { step: 'lint', expected: ['pnpm', 'lint'] },
    { step: 'typecheck', expected: ['pnpm', 'typecheck'] },
    { step: 'related-tests', expected: ['pnpm', 'exec', 'vitest', 'run', '--changed', 'origin/main'] },
    { step: 'deployment-values', expected: ['pnpm', '-s', 'check:deployment-values'] },
    { step: 'docs-tools', expected: ['pnpm', '-s', 'docs:tools', '--check'] },
    { step: 'spec', expected: ['pnpm', 'spec:run'] },
    { step: 'plugin-mod', expected: ['pnpm', 'test:mod'] },
    { step: 'workers', expected: ['pnpm', 'test:workers'] },
    { step: 'smoke', expected: ['pnpm', 'smoke'] },
    { step: 'ui-browser', expected: ['pnpm', '-F', '@bot-2ch/ui', 'test:browser'] },
    { step: 'web-browser', expected: ['pnpm', '-F', '@bot-2ch/web', 'test:browser'] },
  ])('$step without mise', ({ step, expected }) => {
    expect(stepCommand(step, 'origin/main', 'path', [])).toEqual(expected);
  });

  it.each<{ step: GateStep; toolchain: Toolchain; expected: readonly string[] }>([
    { step: 'spec', toolchain: 'mise', expected: ['mise', 'exec', '--', 'pnpm', 'spec:run'] },
    { step: 'spec', toolchain: 'path', expected: ['pnpm', 'spec:run'] },
    { step: 'lint', toolchain: 'mise', expected: ['pnpm', 'lint'] },
    { step: 'related-tests', toolchain: 'mise', expected: ['pnpm', 'exec', 'vitest', 'run', '--changed', 'origin/main'] },
  ])('$step with the $toolchain toolchain', ({ step, toolchain, expected }) => {
    expect(stepCommand(step, 'origin/main', toolchain, [])).toEqual(expected);
  });

  it.each<{ step: GateStep; toolchain: Toolchain; expected: readonly string[] }>([
    { step: 'spec', toolchain: 'mise', expected: ['mise', 'exec', '--', 'pnpm', 'spec:run', 'specs/a.qnt', 'specs/b.qnt'] },
    { step: 'spec', toolchain: 'path', expected: ['pnpm', 'spec:run', 'specs/a.qnt', 'specs/b.qnt'] },
    { step: 'lint', toolchain: 'path', expected: ['pnpm', 'lint'] },
  ])('$step with two specs to run and the $toolchain toolchain', ({ step, toolchain, expected }) => {
    expect(stepCommand(step, 'origin/main', toolchain, ['specs/a.qnt', 'specs/b.qnt'])).toEqual(expected);
  });

  it('measures related tests against the base it is given', () => {
    expect(stepCommand('related-tests', 'abc123', 'path', [])).toEqual(['pnpm', 'exec', 'vitest', 'run', '--changed', 'abc123']);
  });

  it('has a command for every step', () => {
    expect(GATE_STEPS.map((step) => stepCommand(step, 'b', 'path', []).length > 0)).toEqual(GATE_STEPS.map(() => true));
  });
});

describe('toolchainOf: whether quint comes through mise', () => {
  it.each<{ miseOnPath: boolean; expected: Toolchain }>([
    { miseOnPath: true, expected: 'mise' },
    { miseOnPath: false, expected: 'path' },
  ])('mise on PATH: $miseOnPath', ({ miseOnPath, expected }) => {
    expect(toolchainOf(miseOnPath)).toBe(expected);
  });
});

const PLUGIN_MOD_HINT = 'pnpm test:mod runs `claude plugin test`: it needs Claude Code 2.1.353 or later as `claude` on PATH.';

describe('failureHint: what to try when a step fails', () => {
  it.each<{ step: GateStep; toolchain: Toolchain; expected: string | undefined }>([
    { step: 'spec', toolchain: 'mise', expected: 'If mise refused an untrusted config, run `mise trust` in this checkout and push again.' },
    { step: 'spec', toolchain: 'path', expected: undefined },
    { step: 'lint', toolchain: 'mise', expected: undefined },
    { step: 'plugin-mod', toolchain: 'path', expected: PLUGIN_MOD_HINT },
    { step: 'plugin-mod', toolchain: 'mise', expected: PLUGIN_MOD_HINT },
  ])('$step with the $toolchain toolchain', ({ step, toolchain, expected }) => {
    expect(failureHint(step, toolchain)).toBe(expected);
  });
});

describe('gatePlan: whether the gate runs for this push', () => {
  it.each<{ pushed: Pushed; skipRequested: boolean; passed?: boolean; expected: GatePlan }>([
    { pushed: 'head', skipRequested: false, expected: 'run' },
    { pushed: 'nothing', skipRequested: false, expected: 'skip' },
    { pushed: 'other', skipRequested: false, expected: 'refuse' },
    { pushed: 'head', skipRequested: true, expected: 'skip' },
    { pushed: 'other', skipRequested: true, expected: 'skip' },
    { pushed: 'head', skipRequested: false, passed: true, expected: 'passed' },
    { pushed: 'other', skipRequested: false, passed: true, expected: 'refuse' },
    { pushed: 'nothing', skipRequested: false, passed: true, expected: 'skip' },
    { pushed: 'head', skipRequested: true, passed: true, expected: 'skip' },
  ])('$pushed (skip requested: $skipRequested, passed: $passed) -> $expected', ({ pushed, skipRequested, passed = false, expected }) => {
    expect(gatePlan(pushed, skipRequested, passed)).toEqual(expected);
  });
});
