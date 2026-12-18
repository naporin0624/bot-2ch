// Runs every quint command listed in the spec headers and checks each outcome against its `# holds` / `# violated` note.
//   pnpm spec:run                       all specs/*.qnt
//   pnpm spec:run specs/room.qnt        only these files
//   pnpm spec:run --list                the spec files as a JSON array (the CI matrix)
// quint must be on PATH (mise puts it there; locally: mise exec -- pnpm spec:run).
import { spawnSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { judge, parseSpecCommands, type SpecCommand, type Verdict } from './lib/spec-commands';

const specFiles = (): readonly string[] =>
  readdirSync('specs')
    .filter((name) => name.endsWith('.qnt'))
    .toSorted()
    .map((name) => `specs/${name}`);

const execute = (command: SpecCommand): Verdict => {
  const result = spawnSync('quint', command.args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (result.error !== undefined) throw result.error;
  return judge(command, { exitCode: result.status ?? -1, output: `${result.stdout}${result.stderr}` });
};

const describeVerdict = (command: SpecCommand, verdict: Verdict): string => {
  const shown = `quint ${command.args.join(' ')}`;
  switch (verdict.kind) {
    case 'pass':
      return `ok        ${shown} (${command.expect})`;
    case 'mismatch':
      return `MISMATCH  ${shown}: expected ${command.expect}, got ${verdict.actual}`;
    case 'error':
      return `ERROR     ${shown}: quint failed without a verdict (rerun it to see why)`;
    default: {
      const unreachable: never = verdict;
      throw new Error(`unknown verdict ${JSON.stringify(unreachable)}`);
    }
  }
};

const args = process.argv.slice(2);

if (args.includes('--list')) {
  process.stdout.write(`${JSON.stringify(specFiles())}\n`);
} else {
  const files = args.length > 0 ? args : specFiles();
  const parsed = files.map((file) => parseSpecCommands(file, readFileSync(file, 'utf8')));
  const problems = parsed.flatMap((spec) => (spec.kind === 'invalid' ? spec.problems : []));
  if (problems.length > 0) {
    for (const problem of problems) console.error(problem);
    process.exit(1);
  }
  const commands = parsed.flatMap((spec) => (spec.kind === 'parsed' ? spec.commands : []));
  const failures = commands.filter((command) => {
    const verdict = execute(command);
    console.warn(describeVerdict(command, verdict));
    return verdict.kind !== 'pass';
  });
  console.warn(`${commands.length - failures.length}/${commands.length} quint commands behaved as their spec headers say.`);
  if (failures.length > 0) process.exit(1);
}
