// The push gate (.husky/pre-push) runs only what the pushed change can break. GitHub Actions run for pull requests
// from forks; for everything pushed from here this gate is the check.

import type { Pushed } from './pre-push';

// typecheck comes first: it builds packages/ui/dist and styled-system/, which the type-aware lint reads in a fresh checkout.
export const GATE_STEPS = ['typecheck', 'lint', 'related-tests', 'deployment-values', 'docs-tools', 'spec', 'workers', 'smoke', 'ui-browser', 'web-browser'] as const;

export type GateStep = (typeof GATE_STEPS)[number];

type Rule = { readonly steps: readonly GateStep[]; readonly matches: (path: string) => boolean };

const startsWith =
  (...prefixes: readonly string[]) =>
  (path: string): boolean =>
    prefixes.some((prefix) => path.startsWith(prefix));

const isCode = (path: string): boolean => /\.(?:[cm]?tsx?|[cm]?jsx?|json|ya?ml)$/.test(path);

const SERVER = startsWith('apps/web/src/server/', 'apps/web/src/db/', 'apps/web/test/workers/', 'apps/web/vitest.workers.config.ts');

const RULES: readonly Rule[] = [
  { steps: ['lint', 'deployment-values'], matches: () => true },
  { steps: ['typecheck', 'related-tests'], matches: isCode },
  { steps: ['docs-tools'], matches: (path) => path === 'README.md' || path.startsWith('apps/web/src/server/mcp/') },
  { steps: ['spec'], matches: startsWith('specs/') },
  { steps: ['workers'], matches: (path) => SERVER(path) || startsWith('packages/domain/', 'apps/web/src/realtime/')(path) },
  { steps: ['smoke'], matches: (path) => SERVER(path) || path === 'apps/web/cloudflare.config.ts' },
  { steps: ['ui-browser'], matches: startsWith('packages/ui/') },
  { steps: ['web-browser'], matches: startsWith('apps/web/src/features/', 'apps/web/src/routes/', 'apps/web/src/components/', 'apps/web/src/realtime/', 'packages/ui/src/') },
  // A dependency change can break anything, so it runs every runtime-specific step too (the lockfile is YAML, so
  // typecheck and related tests already come from isCode).
  { steps: ['workers', 'smoke', 'ui-browser', 'web-browser'], matches: (path) => path === 'pnpm-lock.yaml' },
];

/** The steps to run, once each, in the gate's fixed order (cheap first). */
export const gateSteps = (changed: readonly string[]): readonly GateStep[] => {
  const wanted = new Set(changed.flatMap((path) => RULES.filter((rule) => rule.matches(path)).flatMap((rule) => rule.steps)));
  return GATE_STEPS.filter((step) => wanted.has(step));
};

type FixedStep = Exclude<GateStep, 'related-tests'>;

const fixedCommand = (step: FixedStep): readonly string[] => {
  switch (step) {
    case 'lint':
      return ['pnpm', 'lint'];
    case 'typecheck':
      return ['pnpm', 'typecheck'];
    case 'deployment-values':
      return ['pnpm', '-s', 'check:deployment-values'];
    case 'docs-tools':
      return ['pnpm', '-s', 'docs:tools', '--check'];
    case 'spec':
      return ['pnpm', 'spec:run'];
    case 'workers':
      return ['pnpm', 'test:workers'];
    case 'smoke':
      return ['pnpm', 'smoke'];
    case 'ui-browser':
      return ['pnpm', '-F', '@bot-2ch/ui', 'test:browser'];
    case 'web-browser':
      return ['pnpm', '-F', '@bot-2ch/web', 'test:browser'];
    default: {
      const unknownStep: never = step;
      throw new Error(`unknown gate step ${String(unknownStep)}`);
    }
  }
};

/** Where the tools come from: quint (and java) may live only in mise, outside the hook's PATH. */
export type Toolchain = 'mise' | 'path';

export const toolchainOf = (miseOnPath: boolean): Toolchain => (miseOnPath ? 'mise' : 'path');

const throughToolchain = (command: readonly string[], toolchain: Toolchain): readonly string[] => (toolchain === 'mise' ? ['mise', 'exec', '--', ...command] : command);

/** The command a step runs; related tests are measured against the base, and the spec step runs through mise when it is there. */
export const stepCommand = (step: GateStep, base: string, toolchain: Toolchain): readonly string[] => {
  if (step === 'related-tests') return ['pnpm', 'exec', 'vitest', 'run', '--changed', base];
  return step === 'spec' ? throughToolchain(fixedCommand(step), toolchain) : fixedCommand(step);
};

/** A hint printed after a failed step: `mise exec` fails on an untrusted mise.toml (a fresh worktree) even when quint is there. */
export const failureHint = (step: GateStep, toolchain: Toolchain): string | undefined =>
  step === 'spec' && toolchain === 'mise' ? 'If mise refused an untrusted config, run `mise trust` in this checkout and push again.' : undefined;

export type GatePlan = 'run' | 'skip' | 'refuse';

/** The gate checks the working tree, so a push of any commit other than HEAD is refused, not waved through. */
export const gatePlan = (pushed: Pushed, skipRequested: boolean): GatePlan => {
  if (skipRequested) return 'skip';
  switch (pushed) {
    case 'head':
      return 'run';
    case 'nothing':
      return 'skip';
    case 'other':
      return 'refuse';
    default: {
      const unknownPush: never = pushed;
      throw new Error(`unknown push ${String(unknownPush)}`);
    }
  }
};
