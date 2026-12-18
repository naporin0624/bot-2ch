// pre-push gate: runs the steps the pushed change can break (scripts/lib/push-gate.ts), cheapest first, and stops at
// the first failure. GATE_BASE overrides the base (default origin/main; every step runs while it does not exist).
// GATE_SKIP=1 skips it. The mutation gate (scripts/pre-push-mutate.ts) runs after it.
import { execFileSync, spawnSync } from 'node:child_process';
import { GATE_STEPS, gateSteps, stepCommand, type GateStep } from './lib/push-gate';

const base = process.env['GATE_BASE'] ?? 'origin/main';
const baseExists = spawnSync('git', ['rev-parse', '--verify', '--quiet', `${base}^{commit}`]).status === 0;
const changed = baseExists
  ? execFileSync('git', ['diff', '--name-only', '-z', `${base}...HEAD`], { encoding: 'utf8' })
      .split('\0')
      .filter((path) => path !== '')
  : [];
const steps: readonly GateStep[] = baseExists ? gateSteps(changed) : GATE_STEPS;

const run = (step: GateStep): boolean => {
  const [command = 'pnpm', ...args] = stepCommand(step, base);
  console.warn(`\npush gate: ${step} (${[command, ...args].join(' ')})`);
  return spawnSync(command, args, { stdio: 'inherit' }).status === 0;
};

if (process.env['GATE_SKIP'] === '1') {
  console.warn('push gate skipped: GATE_SKIP=1.');
} else {
  console.warn(`push gate: ${changed.length} changed file(s) since ${base}; steps: ${steps.join(', ') || 'none'}`);
  const failed = steps.find((step) => !run(step));
  if (failed !== undefined) {
    console.error(`\npush gate: ${failed} failed. Fix it and push again (GATE_SKIP=1 skips the gate).`);
    process.exit(1);
  }
}
