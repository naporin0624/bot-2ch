// pre-push mutation gate (.claude/rules/mutator.md). Gathers git facts, lets decidePrePush choose, and runs
//   mutator --since <base> --threshold-break 100
// MUTATOR_SKIP=1 skips it; MUTATOR_BASE overrides the base ref (default origin/main, skipped while it does not exist).
// It reads git's stdin: a push of anything but HEAD is skipped with the reason (the gate measures the working tree).
import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { classifyPush, decidePrePush, undetectedLines, type MutateScope, type PrePushDecision } from './lib/pre-push';

const git = (...args: readonly string[]): string => execFileSync('git', args, { encoding: 'utf8' });

const nulSeparated = (output: string): readonly string[] => output.split('\0').filter((entry) => entry !== '');

/** `git status --porcelain -z` entries are "XY path"; a rename's original path follows as its own entry. */
const dirtyPaths = (): readonly string[] => nulSeparated(git('status', '--porcelain', '-z', '--untracked-files=all')).map((entry) => (/^.. /.test(entry) ? entry.slice(3) : entry));

const refExists = (ref: string): boolean => spawnSync('git', ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]).status === 0;

const readScope = (): MutateScope => {
  const config: { include?: string[]; exclude?: string[] } = JSON.parse(readFileSync('mutator.config.json', 'utf8'));
  return { include: config.include ?? [], exclude: config.exclude ?? [] };
};

const base = process.env['MUTATOR_BASE'] ?? 'origin/main';
const baseExists = refExists(base);

/** git passes the pushed refs on stdin; a run by hand has none (a TTY), which reads as HEAD. */
const pushStdin = (): string => (process.stdin.isTTY ? '' : readFileSync(0, 'utf8'));

const decision: PrePushDecision = decidePrePush(readScope(), {
  skipRequested: process.env['MUTATOR_SKIP'] === '1',
  pushed: classifyPush(pushStdin(), git('rev-parse', 'HEAD').trim()),
  base,
  baseExists,
  dirty: dirtyPaths(),
  changed: baseExists ? nulSeparated(git('diff', '--name-only', '-z', `${base}...HEAD`)) : [],
});

const runMutator = (since: string): number => {
  const result = spawnSync('pnpm', ['exec', 'mutator', '--since', since, '--threshold-break', '100', '--reporter', 'text', '--reporter', 'json'], { stdio: 'inherit' });
  if (result.status !== 2) return result.status ?? 1;
  const lines = undetectedLines(JSON.parse(readFileSync('.mutator/report/mutation.json', 'utf8')));
  console.error('\nmutation gate: these mutants survived. Add a test, or accept an equivalent one with');
  console.error('  pnpm exec mutator accept <key> --reason "<why it is equivalent>"');
  for (const line of lines) console.error(`  ${line}`);
  return 2;
};

switch (decision.kind) {
  case 'skip': {
    const why = {
      requested: 'MUTATOR_SKIP=1',
      'no-base': `${base} does not exist (no origin yet)`,
      'nothing-pushed': 'the push only deletes refs',
      'not-head': 'the push sends a commit other than HEAD, and mutator can only measure the working tree (check it out and push from there)',
      'no-targets': `no mutated source changed since ${base}`,
    }[decision.reason];
    console.warn(`mutation gate skipped: ${why}.`);
    break;
  }
  case 'block': {
    console.error('mutation gate: mutator measures the working tree, so commit or set aside these changes first (or push with MUTATOR_SKIP=1):');
    for (const file of decision.files) console.error(`  ${file}`);
    process.exit(1);
    break;
  }
  case 'run': {
    const code = runMutator(decision.base);
    if (code !== 0) process.exit(code);
    break;
  }
  default: {
    const unreachable: never = decision;
    throw new Error(`unknown decision ${JSON.stringify(unreachable)}`);
  }
}
