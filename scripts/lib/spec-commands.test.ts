import { describe, expect, it } from 'vitest';
import { judge, parseSpecCommands, type SpecCommand } from './spec-commands';

const header = (...lines: readonly string[]): string =>
  ['// -*- mode: Bluespec; -*-', '/**', ' * Something.', ' *', ' * Commands (from the repo root):', ...lines.map((line) => ` *   ${line}`), ' */', 'module m {}'].join('\n');

const typecheck = 'mise exec -- quint typecheck specs/m.qnt';
const holds = 'mise exec -- quint run specs/m.qnt --main=correct --invariant=safety --max-samples 10000 --max-steps 30   # holds';
const violated = 'mise exec -- quint run specs/m.qnt --main=bug --invariant=safety --max-samples 10000 # violated (bug instance)';

describe('parseSpecCommands', () => {
  it('turns each quint command line into its arguments and the expected outcome', () => {
    expect(parseSpecCommands('specs/m.qnt', header(typecheck, holds, violated))).toEqual({
      kind: 'parsed',
      commands: [
        { file: 'specs/m.qnt', mode: 'typecheck', args: ['typecheck', 'specs/m.qnt'], expect: 'holds' },
        { file: 'specs/m.qnt', mode: 'run', args: ['run', 'specs/m.qnt', '--main=correct', '--invariant=safety', '--max-samples', '10000', '--max-steps', '30'], expect: 'holds' },
        { file: 'specs/m.qnt', mode: 'run', args: ['run', 'specs/m.qnt', '--main=bug', '--invariant=safety', '--max-samples', '10000'], expect: 'violated' },
      ],
    });
  });

  it('reads a witness as an expected violation', () => {
    const witness = 'mise exec -- quint run specs/m.qnt --main=correct --invariant=neverX # violated by design (witness)';
    expect(parseSpecCommands('specs/m.qnt', header(witness))).toMatchObject({ kind: 'parsed', commands: [{ expect: 'violated' }] });
  });

  it('ignores lines outside the comment and prose that mentions quint', () => {
    const text = `${header(holds)}\n// mise exec -- quint run specs/m.qnt --invariant=x # holds\nquint run is mentioned here`;
    expect(parseSpecCommands('specs/m.qnt', text)).toMatchObject({ kind: 'parsed', commands: [{ mode: 'run' }] });
  });

  it('accepts a line without indentation, a note without a space and words after the outcome', () => {
    const text = ['/**', '* mise exec -- quint run specs/m.qnt --invariant=a #holds', ' *   mise exec -- quint run specs/m.qnt --invariant=b   # holds once the fix lands', ' */'].join('\n');
    expect(parseSpecCommands('specs/m.qnt', text)).toEqual({
      kind: 'parsed',
      commands: [
        { file: 'specs/m.qnt', mode: 'run', args: ['run', 'specs/m.qnt', '--invariant=a'], expect: 'holds' },
        { file: 'specs/m.qnt', mode: 'run', args: ['run', 'specs/m.qnt', '--invariant=b'], expect: 'holds' },
      ],
    });
  });

  it('ignores a command that does not start the comment line', () => {
    const text = `${header(holds)}\n * see also x * mise exec -- quint run specs/m.qnt --invariant=c # maybe`;
    expect(parseSpecCommands('specs/m.qnt', text)).toMatchObject({ kind: 'parsed', commands: [{ mode: 'run' }] });
  });

  it('refuses a run line without an expected outcome', () => {
    const bare = 'mise exec -- quint run specs/m.qnt --invariant=safety';
    expect(parseSpecCommands('specs/m.qnt', header(holds, bare))).toEqual({ kind: 'invalid', problems: [`specs/m.qnt: no "# holds" or "# violated" on: ${bare}`] });
  });

  it('refuses an annotation that is neither holds nor violated', () => {
    const odd = 'mise exec -- quint run specs/m.qnt --invariant=safety # maybe';
    expect(parseSpecCommands('specs/m.qnt', header(holds, odd))).toEqual({ kind: 'invalid', problems: [`specs/m.qnt: no "# holds" or "# violated" on: ${odd}`] });
  });

  it('refuses a command for another spec file', () => {
    const other = 'mise exec -- quint run specs/other.qnt --invariant=safety # holds';
    expect(parseSpecCommands('specs/m.qnt', header(holds, other))).toEqual({ kind: 'invalid', problems: [`specs/m.qnt: the command checks another file: ${other}`] });
  });

  it('refuses a spec without a run command', () => {
    expect(parseSpecCommands('specs/m.qnt', header(typecheck))).toEqual({ kind: 'invalid', problems: ['specs/m.qnt: no `quint run` command in the header'] });
    expect(parseSpecCommands('specs/m.qnt', 'module m {}')).toEqual({ kind: 'invalid', problems: ['specs/m.qnt: no `quint run` command in the header'] });
  });

  it.each([
    ['without mise exec', 'quint run specs/m.qnt --invariant=x --max-samples 10 # violated'],
    ['with two spaces', 'mise exec -- quint  run specs/m.qnt --invariant=x # holds'],
    ['a verify', 'mise exec -- quint verify specs/m.qnt --invariant=x # holds'],
    ['two spaces after mise', 'mise  exec -- quint run specs/m.qnt --invariant=x # holds'],
    ['two spaces after exec', 'mise exec  -- quint run specs/m.qnt --invariant=x # holds'],
    ['two spaces after --', 'mise exec --  quint run specs/m.qnt --invariant=x # holds'],
  ])('refuses a quint command line it cannot read (%s), so it is never silently skipped', (_name, line) => {
    expect(parseSpecCommands('specs/m.qnt', header(holds, line))).toEqual({ kind: 'invalid', problems: [`specs/m.qnt: unrecognised quint command: ${line}`] });
  });

  it('refuses an unreadable command line that starts the comment without indentation too', () => {
    const line = 'quint run specs/m.qnt --invariant=x # holds';
    expect(parseSpecCommands('specs/m.qnt', `${header(holds)}\n/**\n* ${line}\n */`)).toEqual({ kind: 'invalid', problems: [`specs/m.qnt: unrecognised quint command: ${line}`] });
  });

  it('lists every problem at once', () => {
    const bare = 'mise exec -- quint run specs/m.qnt --invariant=a';
    const other = 'mise exec -- quint run specs/n.qnt --invariant=b # holds';
    expect(parseSpecCommands('specs/m.qnt', header(bare, other))).toMatchObject({ kind: 'invalid', problems: [expect.stringContaining('no "# holds"'), expect.stringContaining('another file')] });
  });
});

describe('parseSpecCommands: narrowed steps', () => {
  const narrowed = 'mise exec -- quint run specs/m.qnt --main=correct --step=pathStep --invariant=safety --max-samples 10000 # holds';
  const withBody = (body: string): string => `${header(holds, narrowed)}\n${body}`;

  it('accepts a narrowed step whose actions all belong to step, across lines and spacing', () => {
    const body = ['  action step = any { a, b,', '    c, d }', '  action pathStep = any {a, c}'].join('\n');
    expect(parseSpecCommands('specs/m.qnt', withBody(body))).toMatchObject({ kind: 'parsed', commands: [{ mode: 'run' }, { args: expect.arrayContaining(['--step=pathStep']) }] });
  });

  it('refuses a narrowed step with an action that step does not take', () => {
    const body = ['  action step = any { a, b }', '  action pathStep = any { a, lossless }'].join('\n');
    expect(parseSpecCommands('specs/m.qnt', withBody(body))).toEqual({
      kind: 'invalid',
      problems: ['specs/m.qnt: --step=pathStep takes actions that step does not (lossless), so its traces need not be traces of the model'],
    });
  });

  it('refuses a narrowed step that is not an `any { … }` of actions', () => {
    const body = ['  action step = any { a, b }', '  action pathStep = all { a }'].join('\n');
    expect(parseSpecCommands('specs/m.qnt', withBody(body))).toEqual({
      kind: 'invalid',
      problems: ['specs/m.qnt: --step=pathStep must be defined as `action pathStep = any { … }` next to `action step = any { … }`'],
    });
  });

  it('refuses a narrowed step when step itself is not an `any { … }` of actions', () => {
    const body = ['  action step = all { a }', '  action pathStep = any { a }'].join('\n');
    expect(parseSpecCommands('specs/m.qnt', withBody(body))).toMatchObject({ kind: 'invalid' });
  });

  it('accepts a trailing comma in a narrowed step', () => {
    const body = ['  action step = any { a, b }', '  action pathStep = any { a, }'].join('\n');
    expect(parseSpecCommands('specs/m.qnt', withBody(body))).toMatchObject({ kind: 'parsed' });
  });

  it('names every action that step does not take', () => {
    const body = ['  action step = any { a }', '  action pathStep = any { a, x, y }'].join('\n');
    expect(parseSpecCommands('specs/m.qnt', withBody(body))).toEqual({
      kind: 'invalid',
      problems: ['specs/m.qnt: --step=pathStep takes actions that step does not (x, y), so its traces need not be traces of the model'],
    });
  });

  it('reads --step only from a flag that starts with it', () => {
    const odd = 'mise exec -- quint run specs/m.qnt --main=correct --note--step=ghost --invariant=safety # holds';
    expect(parseSpecCommands('specs/m.qnt', header(odd))).toMatchObject({ kind: 'parsed' });
  });

  it('refuses --step without `=`, which would skip the subset check', () => {
    const spaced = 'mise exec -- quint run specs/m.qnt --main=correct --step pathStep --invariant=safety # holds';
    expect(parseSpecCommands('specs/m.qnt', header(spaced))).toEqual({
      kind: 'invalid',
      problems: [`specs/m.qnt: write the step as --step=<name> so the gate can check it: ${spaced}`],
    });
  });

  it('reads the definitions outside comments', () => {
    const body = ['  // action step = any { a, lossless }', '  /* action step = any { a, lossless } */', '  action step = any { a, b }', '  action pathStep = any { a, lossless }'].join('\n');
    expect(parseSpecCommands('specs/m.qnt', withBody(body))).toEqual({
      kind: 'invalid',
      problems: ['specs/m.qnt: --step=pathStep takes actions that step does not (lossless), so its traces need not be traces of the model'],
    });
  });

  it('reads a list with a comment inside it', () => {
    const body = ['  action step = any { a, /* lossless, */ b }', '  action pathStep = any { a, b }'].join('\n');
    expect(parseSpecCommands('specs/m.qnt', withBody(body))).toMatchObject({ kind: 'parsed' });
  });

  it('reads a list with a line comment inside it', () => {
    const body = ['  action step = any { a, // lossless,', '    b }', '  action pathStep = any { a, b }'].join('\n');
    expect(parseSpecCommands('specs/m.qnt', withBody(body))).toMatchObject({ kind: 'parsed' });
  });

  it('refuses a step defined more than once', () => {
    const body = ['  action step = any { a, b }', '  action step = any { a, lossless }', '  action pathStep = any { a }'].join('\n');
    expect(parseSpecCommands('specs/m.qnt', withBody(body))).toEqual({
      kind: 'invalid',
      problems: ['specs/m.qnt: `action step` is defined more than once, so the gate cannot tell which one --step=pathStep is checked against'],
    });
  });

  it('refuses a narrowed step that is not a flat list of action names', () => {
    const body = ['  action step = any { a, b }', '  action pathStep = any { a, all { b } }'].join('\n');
    expect(parseSpecCommands('specs/m.qnt', withBody(body))).toEqual({
      kind: 'invalid',
      problems: ['specs/m.qnt: `action pathStep` could not be read as a flat `any { a, b }` list of action names'],
    });
  });

  it('leaves --step=step to quint', () => {
    const plain = 'mise exec -- quint run specs/m.qnt --main=correct --step=step --invariant=safety # holds';
    expect(parseSpecCommands('specs/m.qnt', header(plain))).toMatchObject({ kind: 'parsed' });
  });
});

describe('judge', () => {
  const run = (expectation: 'holds' | 'violated'): SpecCommand => ({ file: 'specs/m.qnt', mode: 'run', args: ['run', 'specs/m.qnt'], expect: expectation });
  const check: SpecCommand = { file: 'specs/m.qnt', mode: 'typecheck', args: ['typecheck', 'specs/m.qnt'], expect: 'holds' };
  const ok = { exitCode: 0, output: '[State 0]\n[ok] No violation found (17ms).' };
  const violation = { exitCode: 1, output: '[violation] Found an issue (12ms).\nerror: Invariant violated' };
  const argumentError = { exitCode: 1, output: "error: [QNT404] Name 'nope' not found\nerror: Argument error" };

  it('passes a run whose outcome matches the annotation', () => {
    expect(judge(run('holds'), ok)).toEqual({ kind: 'pass' });
    expect(judge(run('violated'), violation)).toEqual({ kind: 'pass' });
  });

  it('reports a run whose outcome is the opposite of the annotation', () => {
    expect(judge(run('holds'), violation)).toEqual({ kind: 'mismatch', actual: 'violated' });
    expect(judge(run('violated'), ok)).toEqual({ kind: 'mismatch', actual: 'holds' });
  });

  it('treats a failure without a violation as an error, not as the expected violation', () => {
    expect(judge(run('violated'), argumentError)).toEqual({ kind: 'error' });
  });

  it('needs both the exit code and the marker', () => {
    expect(judge(run('holds'), { exitCode: 0, output: 'no marker' })).toEqual({ kind: 'error' });
    expect(judge(run('holds'), { exitCode: 1, output: '[ok] No violation found' })).toEqual({ kind: 'error' });
    expect(judge(run('violated'), { exitCode: 0, output: '[violation] Found an issue' })).toEqual({ kind: 'error' });
    expect(judge(run('violated'), { exitCode: 2, output: '[violation] Found an issue' })).toEqual({ kind: 'error' });
  });

  it('passes a typecheck that exits 0 and reports any other exit as an error', () => {
    expect(judge(check, { exitCode: 0, output: '' })).toEqual({ kind: 'pass' });
    expect(judge(check, { exitCode: 1, output: 'error: type mismatch' })).toEqual({ kind: 'error' });
  });
});
