// The pre-push mutation gate (.claude/rules/mutator.md): decides from git facts whether to run mutator, and turns
// its JSON report into one line per mutant that no test caught.
import { matchesGlob } from 'node:path';

export type MutateScope = { readonly include: readonly string[]; readonly exclude: readonly string[] };

export type PrePushFacts = {
  readonly skipRequested: boolean;
  readonly base: string;
  readonly baseExists: boolean;
  /** Paths with staged, unstaged or untracked changes. */
  readonly dirty: readonly string[];
  /** Paths the pushed commits change relative to the base. */
  readonly changed: readonly string[];
};

export type PrePushDecision =
  | { readonly kind: 'run'; readonly base: string }
  | { readonly kind: 'skip'; readonly reason: 'requested' | 'no-base' | 'no-targets' }
  | { readonly kind: 'block'; readonly files: readonly string[] };

export const isMutateTarget = (scope: MutateScope, path: string): boolean => scope.include.some((glob) => matchesGlob(path, glob)) && !scope.exclude.some((glob) => matchesGlob(path, glob));

export const decidePrePush = (scope: MutateScope, facts: PrePushFacts): PrePushDecision => {
  if (facts.skipRequested) return { kind: 'skip', reason: 'requested' };
  if (!facts.baseExists) return { kind: 'skip', reason: 'no-base' };
  const dirtyTargets = facts.dirty.filter((path) => isMutateTarget(scope, path));
  if (dirtyTargets.length > 0) return { kind: 'block', files: dirtyTargets };
  if (!facts.changed.some((path) => isMutateTarget(scope, path))) return { kind: 'skip', reason: 'no-targets' };
  return { kind: 'run', base: facts.base };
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
