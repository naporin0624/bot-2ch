// The push gate (.husky/pre-push) runs only what the pushed change can break. GitHub Actions run for pull requests
// from forks; for everything pushed from here this gate is the check.

import type { Pushed } from './pre-push';
import { isSpecRunner } from './spec-selection';

// patches comes first: the other steps run what is installed. typecheck comes before lint: it builds packages/ui/dist and
// styled-system/, which the type-aware lint reads in a fresh checkout.
export const GATE_STEPS = ['patches', 'typecheck', 'lint', 'related-tests', 'deployment-values', 'docs-tools', 'spec', 'plugin-mod', 'workers', 'smoke', 'ui-browser', 'web-browser'] as const;

export type GateStep = (typeof GATE_STEPS)[number];

type Rule = { readonly steps: readonly GateStep[]; readonly matches: (path: string) => boolean };

const startsWith =
  (...prefixes: readonly string[]) =>
  (path: string): boolean =>
    prefixes.some((prefix) => path.startsWith(prefix));

const isCode = (path: string): boolean => /\.(?:[cm]?tsx?|[cm]?jsx?|json|ya?ml)$/.test(path);

const SERVER = startsWith('apps/web/src/server/', 'apps/web/src/db/', 'apps/web/test/workers/', 'apps/web/vitest.workers.config.ts');

/** Only the smoke runs these as they are deployed: unit tests see parts of some, and the Workers tests have an entry of their own. */
const WORKER_ENTRY: ReadonlySet<string> = new Set([
  'apps/web/cloudflare.config.ts',
  'apps/web/vite.config.ts',
  'apps/web/src/config/deployment.ts',
  'apps/web/src/router.tsx',
  'apps/web/src/server.ts',
]);

/** The SSR wiring behind the entry: only the smoke renders a page through it in the Worker. */
const SSR_WIRING: ReadonlySet<string> = new Set([
  'apps/web/src/features/api/api-fetch.ts',
  'apps/web/src/features/api/server-fetch.ts',
  'apps/web/src/features/route/csp-nonce.ts',
  'apps/web/src/routes/__root.tsx',
]);

/** The public files the smoke fetches (not the app icons), and the package.json whose `build` script it runs. */
const BUILT_AND_SERVED: ReadonlySet<string> = new Set([
  'apps/web/package.json',
  'apps/web/public/favicon.ico',
  'apps/web/public/favicon.svg',
  'apps/web/public/manifest.webmanifest',
  'apps/web/public/offline.html',
  'apps/web/public/sw.js',
]);

/** What every page's CSS is built from. The browser tests measure the layout; only the smoke draws with the CSS of a real build. */
const STYLING: ReadonlySet<string> = new Set(['apps/web/panda.config.ts', 'apps/web/postcss.config.cjs', 'apps/web/src/styles.css']);

const RULES: readonly Rule[] = [
  { steps: ['patches', 'lint', 'deployment-values'], matches: () => true },
  { steps: ['typecheck', 'related-tests'], matches: isCode },
  { steps: ['docs-tools'], matches: (path) => path === 'docs/mcp-tools.md' || path.startsWith('apps/web/src/server/mcp/') },
  { steps: ['spec'], matches: (path) => path.startsWith('specs/') || isSpecRunner(path) },
  // The mod runs inside Claude Code, which only `claude plugin test` (hooks/mod.test.tsx) stands in for.
  { steps: ['plugin-mod'], matches: (path) => startsWith('plugins/bot-2ch-memory/')(path) || path === 'scripts/plugin-test.ts' },
  { steps: ['workers'], matches: (path) => SERVER(path) || startsWith('packages/domain/', 'apps/web/src/realtime/')(path) },
  { steps: ['smoke'], matches: (path) => SERVER(path) || WORKER_ENTRY.has(path) || SSR_WIRING.has(path) || BUILT_AND_SERVED.has(path) },
  // The smoke opens every ui kind in a browser.
  { steps: ['smoke'], matches: startsWith('scripts/smoke/', 'packages/ui/src/', 'packages/domain/src/ui-spec/', 'apps/web/src/ui-spec/', 'apps/web/src/features/markdown/') },
  { steps: ['ui-browser'], matches: startsWith('packages/ui/') },
  { steps: ['web-browser'], matches: startsWith('apps/web/src/features/', 'apps/web/src/routes/', 'apps/web/src/components/', 'apps/web/src/realtime/', 'apps/web/src/ui-spec/', 'packages/ui/src/') },
  { steps: ['smoke', 'web-browser'], matches: (path) => STYLING.has(path) },
  // A dependency change can break anything, so it runs every runtime-specific step too (the lockfile is YAML, so
  // typecheck and related tests already come from isCode).
  { steps: ['workers', 'smoke', 'ui-browser', 'web-browser'], matches: (path) => path === 'pnpm-lock.yaml' },
];

/** The steps to run, once each, in the gate's fixed order (cheap first). `specs` are the ones to run (specsToRun): with none, the spec step is left out. */
export const gateSteps = (changed: readonly string[], specs: readonly string[]): readonly GateStep[] => {
  const wanted = new Set(changed.flatMap((path) => RULES.filter((rule) => rule.matches(path)).flatMap((rule) => rule.steps)));
  return GATE_STEPS.filter((step) => wanted.has(step) && (step !== 'spec' || specs.length > 0));
};

type FixedStep = Exclude<GateStep, 'related-tests'>;

// A record keyed by every fixed step: a step without a command does not typecheck.
const FIXED_COMMANDS: Readonly<Record<FixedStep, readonly string[]>> = {
  patches: ['pnpm', '-s', 'check:patches'],
  lint: ['pnpm', 'lint'],
  typecheck: ['pnpm', 'typecheck'],
  'deployment-values': ['pnpm', '-s', 'check:deployment-values'],
  'docs-tools': ['pnpm', '-s', 'docs:tools', '--check'],
  spec: ['pnpm', 'spec:run'],
  'plugin-mod': ['pnpm', 'test:mod'],
  workers: ['pnpm', 'test:workers'],
  smoke: ['pnpm', 'smoke'],
  'ui-browser': ['pnpm', '-F', '@bot-2ch/ui', 'test:browser'],
  'web-browser': ['pnpm', '-F', '@bot-2ch/web', 'test:browser'],
};

const fixedCommand = (step: FixedStep): readonly string[] => FIXED_COMMANDS[step];

/** Where the tools come from: quint (and java) may live only in mise, outside the hook's PATH. */
export type Toolchain = 'mise' | 'path';

export const toolchainOf = (miseOnPath: boolean): Toolchain => (miseOnPath ? 'mise' : 'path');

const throughToolchain = (command: readonly string[], toolchain: Toolchain): readonly string[] => (toolchain === 'mise' ? ['mise', 'exec', '--', ...command] : command);

/** The command a step runs; related tests are measured against the base. The spec step runs through mise when it is there, for the given specs (none: all of them). */
export const stepCommand = (step: GateStep, base: string, toolchain: Toolchain, specs: readonly string[]): readonly string[] => {
  if (step === 'related-tests') return ['pnpm', 'exec', 'vitest', 'run', '--changed', base];
  return step === 'spec' ? throughToolchain([...fixedCommand(step), ...specs], toolchain) : fixedCommand(step);
};

/** A hint printed after a failed step: `mise exec` fails on an untrusted mise.toml (a fresh worktree) even when quint is there. */
export const failureHint = (step: GateStep, toolchain: Toolchain): string | undefined => {
  if (step === 'plugin-mod') return 'pnpm test:mod runs `claude plugin test`: it needs Claude Code 2.1.353 or later as `claude` on PATH.';
  return step === 'spec' && toolchain === 'mise' ? 'If mise refused an untrusted config, run `mise trust` in this checkout and push again.' : undefined;
};

export type GatePlan = 'run' | 'skip' | 'refuse' | 'passed';

/** The gate checks the working tree, so a push of any commit other than HEAD is refused, not waved through. `passed`: `pnpm ship` already checked HEAD. */
export const gatePlan = (pushed: Pushed, skipRequested: boolean, passed: boolean): GatePlan => {
  if (skipRequested) return 'skip';
  switch (pushed) {
    case 'head':
      return passed ? 'passed' : 'run';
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
