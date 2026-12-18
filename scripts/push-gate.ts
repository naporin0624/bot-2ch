// pre-push gate: runs the steps the pushed change can break (scripts/lib/push-gate.ts), cheapest first, and stops at
// the first failure. GATE_BASE overrides the base (default origin/main; every step runs while it does not exist).
// GATE_SKIP=1 skips it. The mutation gate (scripts/pre-push-mutate.ts) runs after it.
import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { classifyPush } from './lib/pre-push';
import { GATE_STEPS, failureHint, gatePlan, gateSteps, stepCommand, toolchainOf, type GateStep } from './lib/push-gate';

const base = process.env['GATE_BASE'] ?? 'origin/main';
const baseExists = spawnSync('git', ['rev-parse', '--verify', '--quiet', `${base}^{commit}`]).status === 0;
const changed = baseExists
  ? execFileSync('git', ['diff', '--name-only', '-z', `${base}...HEAD`], { encoding: 'utf8' })
      .split('\0')
      .filter((path) => path !== '')
  : [];
const steps: readonly GateStep[] = baseExists ? gateSteps(changed) : GATE_STEPS;
const toolchain = toolchainOf(spawnSync('mise', ['--version'], { stdio: 'ignore' }).status === 0);

const run = (step: GateStep): boolean => {
  const [command = 'pnpm', ...args] = stepCommand(step, base, toolchain);
  console.warn(`\npush gate: ${step} (${[command, ...args].join(' ')})`);
  return spawnSync(command, args, { stdio: 'inherit' }).status === 0;
};

/** git passes the pushed refs on stdin; a run by hand has none (a TTY), which reads as HEAD. */
const pushStdin = (): string => (process.stdin.isTTY ? '' : readFileSync(0, 'utf8'));
const head = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();

const runSteps = (): void => {
  console.warn(`push gate: ${changed.length} changed file(s) since ${base}; steps: ${steps.join(', ') || 'none'}`);
  const failed = steps.find((step) => !run(step));
  if (failed === undefined) return;
  console.error(`\npush gate: ${failed} failed. Fix it and push again (GATE_SKIP=1 skips the gate).`);
  const hint = failureHint(failed, toolchain);
  if (hint !== undefined) console.error(hint);
  process.exit(1);
};

switch (gatePlan(classifyPush(pushStdin(), head), process.env['GATE_SKIP'] === '1')) {
  case 'run':
    runSteps();
    break;
  case 'skip':
    console.warn('push gate skipped: GATE_SKIP=1, or the push only deletes refs.');
    break;
  case 'refuse':
    console.error('push gate: the push sends a commit other than HEAD, and the gate checks the working tree. Check it out and push from there (or GATE_SKIP=1).');
    process.exit(1);
    break;
  default:
    break;
}
