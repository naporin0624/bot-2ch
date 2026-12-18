import { describe, expect, it } from 'vitest';
import { classifyPush, decidePrePush, isMutateTarget, undetectedLines, type MutateScope, type PrePushFacts } from './pre-push';

const scope: MutateScope = { include: ['packages/domain/src/**', 'scripts/lib/**'], exclude: ['**/*.{test,spec}.ts', '**/*.tsx'] };

const facts = (overrides: Partial<PrePushFacts> = {}): PrePushFacts => ({
  skipRequested: false,
  base: 'origin/main',
  baseExists: true,
  pushed: 'head',
  dirty: [],
  changed: ['packages/domain/src/trip.ts'],
  ...overrides,
});

describe('isMutateTarget', () => {
  it.each([
    ['packages/domain/src/trip.ts', true],
    ['scripts/lib/pre-push.ts', true],
    ['packages/domain/src/trip.test.ts', false],
    ['packages/domain/src/view.tsx', false],
    ['apps/web/src/server/app.ts', false],
    ['README.md', false],
  ])('%s → %s', (path, expected) => {
    expect(isMutateTarget(scope, path)).toBe(expected);
  });
});

describe('decidePrePush', () => {
  it('runs mutator against the base when the push changes a target and the tree is clean', () => {
    expect(decidePrePush(scope, facts())).toEqual({ kind: 'run', base: 'origin/main' });
  });

  it('skips on request, even with a dirty tree or a missing base', () => {
    expect(decidePrePush(scope, facts({ skipRequested: true, baseExists: false, dirty: ['packages/domain/src/trip.ts'] }))).toEqual({ kind: 'skip', reason: 'requested' });
  });

  it('skips when the base ref is missing (no origin yet)', () => {
    expect(decidePrePush(scope, facts({ baseExists: false, dirty: ['packages/domain/src/trip.ts'] }))).toEqual({ kind: 'skip', reason: 'no-base' });
  });

  it('blocks when a target has uncommitted or untracked changes, listing only those', () => {
    expect(decidePrePush(scope, facts({ dirty: ['README.md', 'scripts/lib/x.ts', 'packages/domain/src/trip.ts'] }))).toEqual({
      kind: 'block',
      files: ['scripts/lib/x.ts', 'packages/domain/src/trip.ts'],
    });
  });

  it('ignores dirty files that mutator does not measure', () => {
    expect(decidePrePush(scope, facts({ dirty: ['README.md', 'packages/domain/src/trip.test.ts'] }))).toEqual({ kind: 'run', base: 'origin/main' });
  });

  it('skips when the pushed commits change no target', () => {
    expect(decidePrePush(scope, facts({ changed: ['README.md', 'packages/domain/src/trip.test.ts'] }))).toEqual({ kind: 'skip', reason: 'no-targets' });
    expect(decidePrePush(scope, facts({ changed: [] }))).toEqual({ kind: 'skip', reason: 'no-targets' });
  });
});

describe('decidePrePush: what is pushed', () => {
  it('skips a push of another commit than HEAD: mutator measures the working tree, not that commit', () => {
    expect(decidePrePush(scope, facts({ pushed: 'other', dirty: ['packages/domain/src/trip.ts'] }))).toEqual({ kind: 'skip', reason: 'not-head' });
  });

  it('skips a push that only deletes refs', () => {
    expect(decidePrePush(scope, facts({ pushed: 'nothing', dirty: ['packages/domain/src/trip.ts'] }))).toEqual({ kind: 'skip', reason: 'nothing-pushed' });
  });
});

describe('classifyPush (the pre-push hook stdin: <local ref> <local sha> <remote ref> <remote sha>)', () => {
  const head = 'a'.repeat(40);
  const other = 'b'.repeat(40);
  const zero = '0'.repeat(40);
  const line = (sha: string) => `refs/heads/x ${sha} refs/heads/x ${'c'.repeat(40)}`;
  it.each([
    ['no input (run by hand)', '', 'head'],
    ['HEAD', `${line(head)}\n`, 'head'],
    ['HEAD twice, a blank line', `${line(head)}\n\n${line(head)}`, 'head'],
    ['another commit', line(other), 'other'],
    ['HEAD and another commit', `${line(head)}\n${line(other)}`, 'other'],
    ['HEAD and a line of spaces', `${line(head)}\n   `, 'head'],
    ['a sha that ends in zeros is no deletion', line(`1${'0'.repeat(39)}`), 'other'],
    ['a sha that starts with zeros is no deletion', line(`0${'a'.repeat(39)}`), 'other'],
    ['a deletion only', `(delete) ${zero} refs/heads/x ${other}`, 'nothing'],
    ['HEAD and a deletion', `${line(head)}\n(delete) ${zero} refs/heads/y ${other}`, 'head'],
  ] as const)('%s → %s', (_name, stdin, expected) => {
    expect(classifyPush(stdin, head)).toBe(expected);
  });
});

describe('undetectedLines', () => {
  const mutant = (id: string, status: string, line: number) => ({ id, status, mutatorName: 'EqualityOperator', replacement: 'a <= b', location: { start: { line, column: 3 } } });

  it('lists survived and unreached mutants one per line with their accept key', () => {
    const report = {
      files: {
        'packages/domain/src/a.ts': { mutants: [mutant('k1', 'Killed', 1), mutant('k2', 'Survived', 2), mutant('k3', 'Ignored', 3), mutant('k4', 'Pending', 4)] },
        'scripts/lib/b.ts': { mutants: [mutant('k5', 'NoCoverage', 5)] },
      },
    };
    expect(undetectedLines(report)).toEqual(['packages/domain/src/a.ts:2:3  Survived  EqualityOperator → a <= b  (key k2)', 'scripts/lib/b.ts:5:3  NoCoverage  EqualityOperator → a <= b  (key k5)']);
  });

  it('returns nothing for a report it cannot read', () => {
    expect(undetectedLines(null)).toEqual([]);
    expect(undetectedLines({})).toEqual([]);
    expect(undetectedLines({ files: { 'a.ts': { mutants: 'nope' } } })).toEqual([]);
    expect(undetectedLines({ files: { 'a.ts': null } })).toEqual([]);
    expect(undetectedLines({ files: { 'a.ts': { mutants: [null, { status: 'Survived' }] } } })).toEqual(['a.ts:?:?  Survived  ? → ?  (key ?)']);
  });
});
