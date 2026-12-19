// The quint commands each spec lists in its header comment, with the outcome its trailing note expects. CI runs
// exactly these (scripts/spec-run.ts), so the header stays the single list of what a spec claims.

export type Expectation = 'holds' | 'violated';

export type SpecCommand = {
  readonly file: string;
  readonly mode: 'typecheck' | 'run';
  readonly args: readonly string[];
  readonly expect: Expectation;
};

export type ParsedSpec = { readonly kind: 'parsed'; readonly commands: readonly SpecCommand[] } | { readonly kind: 'invalid'; readonly problems: readonly string[] };

type CommandLine = { readonly kind: 'command'; readonly command: SpecCommand };
type ProblemLine = { readonly kind: 'problem'; readonly problem: string };
type LineResult = CommandLine | ProblemLine | undefined;

const COMMAND_LINE = /^\s*\*\s+(mise exec -- quint (typecheck|run) (\S+)([^#]*)(?:#\s*(.*))?)/;
/** A comment line that starts like a quint command; one COMMAND_LINE cannot read would never run in CI. */
const COMMAND_LIKE = /^\s*\*\s+((?:mise\s+exec\s+--\s+)?quint\s+(?:run|typecheck|verify)\b.*?)\s*$/;

const expectationOf = (mode: SpecCommand['mode'], note: string | undefined): Expectation | undefined => {
  if (mode === 'typecheck') return 'holds';
  if (note?.startsWith('holds') === true) return 'holds';
  if (note?.startsWith('violated') === true) return 'violated';
  return undefined;
};

const parseLine = (file: string, line: string): LineResult => {
  const match = COMMAND_LINE.exec(line);
  if (match === null) {
    const unread = COMMAND_LIKE.exec(line)?.[1];
    return unread === undefined ? undefined : { kind: 'problem', problem: `${file}: unrecognised quint command: ${unread}` };
  }
  const [, shown, rawMode, target, rest, note] = match;
  const mode = rawMode === 'typecheck' ? 'typecheck' : 'run';
  if (target !== file) return { kind: 'problem', problem: `${file}: the command checks another file: ${shown}` };
  const expectation = expectationOf(mode, note);
  if (expectation === undefined) return { kind: 'problem', problem: `${file}: no "# holds" or "# violated" on: ${shown}` };
  const flags = (rest ?? '').split(' ').filter((flag) => flag !== '');
  if (flags.includes('--step')) return { kind: 'problem', problem: `${file}: write the step as --step=<name> so the gate can check it: ${shown}` };
  return { kind: 'command', command: { file, mode, args: [mode, file, ...flags], expect: expectation } };
};

const isCommand = (result: LineResult): result is CommandLine => result?.kind === 'command';
const isProblem = (result: LineResult): result is ProblemLine => result?.kind === 'problem';

/** How `action <name> = any { … }` reads once comments are gone. */
type AnyDefinition = { readonly kind: 'found'; readonly members: ReadonlySet<string> } | { readonly kind: 'missing' } | { readonly kind: 'duplicate' } | { readonly kind: 'unreadable' };

const withoutComments = (text: string): string => text.replaceAll(/\/\*[\s\S]*?\*\//g, '').replaceAll(/\/\/.*/g, '');

const ACTION_NAME = /^\w+$/;

const anyDefinition = (code: string, name: string): AnyDefinition => {
  const bodies = [...code.matchAll(new RegExp(`action\\s+${name}\\s*=\\s*any\\s*\\{([^}]*)\\}`, 'g'))].map(([, body]) => body);
  const [body, ...others] = bodies;
  if (body === undefined) return { kind: 'missing' };
  if (others.length > 0) return { kind: 'duplicate' };
  const members = body
    .split(',')
    .map((member) => member.trim())
    .filter((member) => member !== '');
  return members.every((member) => ACTION_NAME.test(member)) ? { kind: 'found', members: new Set(members) } : { kind: 'unreadable' };
};

type MissedDefinition = Exclude<AnyDefinition, { readonly kind: 'found' }>;

/** Why a definition cannot be used for the check. */
const definitionProblem = (file: string, name: string, narrowed: string, definition: MissedDefinition): string => {
  const problems: Readonly<Record<MissedDefinition['kind'], string>> = {
    missing: `${file}: --step=${narrowed} must be defined as \`action ${narrowed} = any { … }\` next to \`action step = any { … }\``,
    duplicate: `${file}: \`action ${name}\` is defined more than once, so the gate cannot tell which one --step=${narrowed} is checked against`,
    unreadable: `${file}: \`action ${name}\` could not be read as a flat \`any { a, b }\` list of action names`,
  };
  return problems[definition.kind];
};

const STEP_FLAG = '--step=';

/** A run over `--step=<name>` only shows behaviours of the model when every action of <name> is an action of step. */
const narrowedStepProblem = (file: string, code: string, name: string): string | undefined => {
  const narrowed = anyDefinition(code, name);
  if (narrowed.kind !== 'found') return definitionProblem(file, name, name, narrowed);
  const step = anyDefinition(code, 'step');
  if (step.kind !== 'found') return definitionProblem(file, 'step', name, step);
  const extra = [...narrowed.members].filter((member) => !step.members.has(member));
  return extra.length === 0 ? undefined : `${file}: --step=${name} takes actions that step does not (${extra.join(', ')}), so its traces need not be traces of the model`;
};

const narrowedStepNames = (commands: readonly SpecCommand[]): readonly string[] => [
  ...new Set(commands.flatMap((command) => command.args.flatMap((arg) => (arg.startsWith(STEP_FLAG) ? [arg.slice(STEP_FLAG.length)] : []))).filter((name) => name !== 'step')),
];

export const parseSpecCommands = (file: string, text: string): ParsedSpec => {
  const results = text.split('\n').map((line) => parseLine(file, line));
  const commands = results.filter(isCommand).map((result) => result.command);
  const lineProblems = results.filter(isProblem).map((result) => result.problem);
  const code = withoutComments(text);
  const stepProblems = narrowedStepNames(commands).flatMap((name) => narrowedStepProblem(file, code, name) ?? []);
  const problems = [...lineProblems, ...stepProblems];
  const missingRun = commands.some((command) => command.mode === 'run') || problems.length > 0 ? [] : [`${file}: no \`quint run\` command in the header`];
  const all = [...problems, ...missingRun];
  return all.length === 0 ? { kind: 'parsed', commands } : { kind: 'invalid', problems: all };
};

export type Outcome = { readonly exitCode: number; readonly output: string };

export type Verdict = { readonly kind: 'pass' } | { readonly kind: 'mismatch'; readonly actual: Expectation } | { readonly kind: 'error' };

/** quint exits 1 for a violation and for any other failure, so the result marker decides which it was. */
const observed = (command: SpecCommand, outcome: Outcome): Expectation | undefined => {
  if (command.mode === 'typecheck') return outcome.exitCode === 0 ? 'holds' : undefined;
  if (outcome.exitCode === 0 && outcome.output.includes('[ok]')) return 'holds';
  if (outcome.exitCode === 1 && outcome.output.includes('[violation]')) return 'violated';
  return undefined;
};

export const judge = (command: SpecCommand, outcome: Outcome): Verdict => {
  const actual = observed(command, outcome);
  if (actual === undefined) return { kind: 'error' };
  return actual === command.expect ? { kind: 'pass' } : { kind: 'mismatch', actual };
};
