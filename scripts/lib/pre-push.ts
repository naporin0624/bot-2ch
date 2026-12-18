// The pre-push mutation gate (.claude/rules/mutator.md): decides from git facts whether to run mutator, and turns
// its JSON report into one line per mutant that no test caught.
import { matchesGlob } from 'node:path';

export type MutateScope = { readonly include: readonly string[]; readonly exclude: readonly string[] };

/** What the push sends: the checked-out HEAD, another commit (a branch not checked out), or only deletions. */
export type Pushed = 'head' | 'other' | 'nothing';

export type PrePushFacts = {
  readonly skipRequested: boolean;
  readonly pushed: Pushed;
  readonly base: string;
  readonly baseExists: boolean;
  /** Paths with staged, unstaged or untracked changes. */
  readonly dirty: readonly string[];
  /** Paths the pushed commits change relative to the base. */
  readonly changed: readonly string[];
};

export type PrePushDecision =
  | { readonly kind: 'run'; readonly base: string }
  | { readonly kind: 'skip'; readonly reason: 'requested' | 'no-base' | 'nothing-pushed' | 'not-head' | 'no-targets' }
  | { readonly kind: 'block'; readonly files: readonly string[] };

export const isMutateTarget = (scope: MutateScope, path: string): boolean => scope.include.some((glob) => matchesGlob(path, glob)) && !scope.exclude.some((glob) => matchesGlob(path, glob));

export const decidePrePush = (scope: MutateScope, facts: PrePushFacts): PrePushDecision => {
  if (facts.skipRequested) return { kind: 'skip', reason: 'requested' };
  if (!facts.baseExists) return { kind: 'skip', reason: 'no-base' };
  if (facts.pushed === 'nothing') return { kind: 'skip', reason: 'nothing-pushed' };
  if (facts.pushed === 'other') return { kind: 'skip', reason: 'not-head' };
  const dirtyTargets = facts.dirty.filter((path) => isMutateTarget(scope, path));
  if (dirtyTargets.length > 0) return { kind: 'block', files: dirtyTargets };
  if (!facts.changed.some((path) => isMutateTarget(scope, path))) return { kind: 'skip', reason: 'no-targets' };
  return { kind: 'run', base: facts.base };
};

const DELETED = /^0+$/;

/** Reads git's pre-push stdin: every non-deleting line's local sha must be HEAD for the gate to measure it. */
export const classifyPush = (stdin: string, head: string): Pushed => {
  const lines = stdin.split('\n').filter((line) => line.trim() !== '');
  if (lines.length === 0) return 'head';
  const shas = lines.map((line) => line.split(' ')[1] ?? '').filter((sha) => !DELETED.test(sha));
  if (shas.length === 0) return 'nothing';
  return shas.every((sha) => sha === head) ? 'head' : 'other';
};

type Fields = { readonly [key: string]: unknown };

const isFields = (value: unknown): value is Fields => typeof value === 'object' && value !== null;

const at = (value: unknown, key: string): unknown => (isFields(value) ? value[key] : undefined);

const shown = (value: unknown): string => (typeof value === 'string' || typeof value === 'number' ? String(value) : '?');

const UNDETECTED = new Set(['Survived', 'NoCoverage']);

const mutantLine = (file: string, mutant: unknown): string => {
  const start = at(at(mutant, 'location'), 'start');
  return `${file}:${shown(at(start, 'line'))}:${shown(at(start, 'column'))}  ${shown(at(mutant, 'status'))}  ${shown(at(mutant, 'mutatorName'))} → ${shown(at(mutant, 'replacement'))}  (key ${shown(at(mutant, 'id'))})`;
};

/** One line per mutant no test caught, read defensively from mutator's mutation.json. */
export const undetectedLines = (report: unknown): readonly string[] => {
  const files = at(report, 'files');
  if (!isFields(files)) return [];
  return Object.entries(files).flatMap(([file, entry]) => {
    const mutants = at(entry, 'mutants');
    if (!Array.isArray(mutants)) return [];
    return mutants.filter((mutant) => UNDETECTED.has(shown(at(mutant, 'status')))).map((mutant) => mutantLine(file, mutant));
  });
};
