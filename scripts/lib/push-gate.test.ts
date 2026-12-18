import { describe, expect, it } from 'vitest';
import type { Pushed } from './pre-push';
import { GATE_STEPS, failureHint, gatePlan, gateSteps, stepCommand, toolchainOf, type GatePlan, type GateStep, type Toolchain } from './push-gate';

describe('gateSteps: what the push gate runs for the changed paths', () => {
  it.each<{ name: string; changed: readonly string[]; expected: readonly GateStep[] }>([
    { name: 'nothing changed', changed: [], expected: [] },
    { name: 'a doc only', changed: ['docs/notes.md'], expected: ['lint', 'deployment-values'] },
    {
      name: 'a domain function',
      changed: ['packages/domain/src/trip.ts'],
      expected: ['typecheck', 'lint', 'related-tests', 'deployment-values', 'workers'],
    },
    {
      name: 'a server service',
      changed: ['apps/web/src/server/services/post/index.ts'],
      expected: ['typecheck', 'lint', 'related-tests', 'deployment-values', 'workers', 'smoke'],
    },
    {
      name: 'a migration',
      changed: ['apps/web/src/db/migrations/0009_x.sql'],
      expected: ['lint', 'deployment-values', 'workers', 'smoke'],
    },
    {
      name: 'a thread view component',
      changed: ['apps/web/src/features/thread/thread-view/index.tsx'],
      expected: ['typecheck', 'lint', 'related-tests', 'deployment-values', 'web-browser'],
    },
    {
      name: 'the realtime client (server and browser both read it)',
      changed: ['apps/web/src/realtime/stream-driver.ts'],
      expected: ['typecheck', 'lint', 'related-tests', 'deployment-values', 'workers', 'web-browser'],
    },
    {
      name: 'a design-system component',
      changed: ['packages/ui/src/dialog/index.tsx'],
      expected: ['typecheck', 'lint', 'related-tests', 'deployment-values', 'ui-browser', 'web-browser'],
    },
    { name: 'a quint spec', changed: ['specs/thread-follow.qnt'], expected: ['lint', 'deployment-values', 'spec'] },
    {
      name: 'an MCP tool definition',
      changed: ['apps/web/src/server/mcp/tools/posts.ts'],
      expected: ['typecheck', 'lint', 'related-tests', 'deployment-values', 'docs-tools', 'workers', 'smoke'],
    },
    { name: 'the README', changed: ['README.md'], expected: ['lint', 'deployment-values', 'docs-tools'] },
    {
      name: 'the Worker config',
      changed: ['apps/web/cloudflare.config.ts'],
      expected: ['typecheck', 'lint', 'related-tests', 'deployment-values', 'smoke'],
    },
    {
      name: 'a lockfile',
      changed: ['pnpm-lock.yaml'],
      expected: ['typecheck', 'lint', 'related-tests', 'deployment-values', 'workers', 'smoke', 'ui-browser', 'web-browser'],
    },
  ])('$name', ({ changed, expected }) => {
    expect(gateSteps(changed)).toEqual(expected);
  });

  it.each([['tools/a.ts'], ['tools/a.mts'], ['tools/a.cts'], ['tools/a.tsx'], ['tools/a.js'], ['tools/a.mjs'], ['tools/a.jsx'], ['tools/a.json'], ['tools/a.yml'], ['tools/a.yaml']])(
    'treats %s as code',
    (path) => {
      expect(gateSteps([path])).toEqual(['typecheck', 'lint', 'related-tests', 'deployment-values']);
    },
  );

  it.each([['tools/a.ts.orig'], ['tools/a.xts'], ['tools/a.jsonl'], ['tools/a.md']])('does not treat %s as code', (path) => {
    expect(gateSteps([path])).toEqual(['lint', 'deployment-values']);
  });

  it('runs each step once however many paths ask for it', () => {
    expect(gateSteps(['apps/web/src/server/a.ts', 'apps/web/src/server/b.ts', 'packages/domain/src/c.ts'])).toEqual(['typecheck', 'lint', 'related-tests', 'deployment-values', 'workers', 'smoke']);
  });
});

describe('stepCommand: the command each step runs', () => {
  it.each<{ step: GateStep; expected: readonly string[] }>([
    { step: 'lint', expected: ['pnpm', 'lint'] },
    { step: 'typecheck', expected: ['pnpm', 'typecheck'] },
    { step: 'related-tests', expected: ['pnpm', 'exec', 'vitest', 'run', '--changed', 'origin/main'] },
    { step: 'deployment-values', expected: ['pnpm', '-s', 'check:deployment-values'] },
    { step: 'docs-tools', expected: ['pnpm', '-s', 'docs:tools', '--check'] },
    { step: 'spec', expected: ['pnpm', 'spec:run'] },
    { step: 'workers', expected: ['pnpm', 'test:workers'] },
    { step: 'smoke', expected: ['pnpm', 'smoke'] },
    { step: 'ui-browser', expected: ['pnpm', '-F', '@bot-2ch/ui', 'test:browser'] },
    { step: 'web-browser', expected: ['pnpm', '-F', '@bot-2ch/web', 'test:browser'] },
  ])('$step without mise', ({ step, expected }) => {
    expect(stepCommand(step, 'origin/main', 'path')).toEqual(expected);
  });

  it.each<{ step: GateStep; toolchain: Toolchain; expected: readonly string[] }>([
    { step: 'spec', toolchain: 'mise', expected: ['mise', 'exec', '--', 'pnpm', 'spec:run'] },
    { step: 'spec', toolchain: 'path', expected: ['pnpm', 'spec:run'] },
    { step: 'lint', toolchain: 'mise', expected: ['pnpm', 'lint'] },
    { step: 'related-tests', toolchain: 'mise', expected: ['pnpm', 'exec', 'vitest', 'run', '--changed', 'origin/main'] },
  ])('$step with the $toolchain toolchain', ({ step, toolchain, expected }) => {
    expect(stepCommand(step, 'origin/main', toolchain)).toEqual(expected);
  });

  it('measures related tests against the base it is given', () => {
    expect(stepCommand('related-tests', 'abc123', 'path')).toEqual(['pnpm', 'exec', 'vitest', 'run', '--changed', 'abc123']);
  });

  it('has a command for every step', () => {
    expect(GATE_STEPS.map((step) => stepCommand(step, 'b', 'path').length > 0)).toEqual(GATE_STEPS.map(() => true));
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

describe('failureHint: what to try when a step fails', () => {
  it.each<{ step: GateStep; toolchain: Toolchain; expected: string | undefined }>([
    { step: 'spec', toolchain: 'mise', expected: 'If mise refused an untrusted config, run `mise trust` in this checkout and push again.' },
    { step: 'spec', toolchain: 'path', expected: undefined },
    { step: 'lint', toolchain: 'mise', expected: undefined },
  ])('$step with the $toolchain toolchain', ({ step, toolchain, expected }) => {
    expect(failureHint(step, toolchain)).toBe(expected);
  });
});

describe('gatePlan: whether the gate runs for this push', () => {
  it.each<{ pushed: Pushed; skipRequested: boolean; expected: GatePlan }>([
    { pushed: 'head', skipRequested: false, expected: 'run' },
    { pushed: 'nothing', skipRequested: false, expected: 'skip' },
    { pushed: 'other', skipRequested: false, expected: 'refuse' },
    { pushed: 'head', skipRequested: true, expected: 'skip' },
    { pushed: 'other', skipRequested: true, expected: 'skip' },
  ])('$pushed (skip requested: $skipRequested) -> $expected', ({ pushed, skipRequested, expected }) => {
    expect(gatePlan(pushed, skipRequested)).toEqual(expected);
  });
});
