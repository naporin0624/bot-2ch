import { execFile } from 'node:child_process';
import { access } from 'node:fs/promises';
import { join } from 'node:path';

import { projectKey } from './config.ts';
import { err, fromPromise, ok } from './result.ts';
import type { Result } from './result.ts';

export type ProjectError = { readonly kind: 'git'; readonly message: string };

type Project = { readonly key: string; readonly root: string; readonly hasMarker: boolean };

type GitOutcome = { readonly code: number | string | null; readonly stdout: string; readonly message: string };

const MARKER = '.bot2ch-memory';

const runGit = (cwd: string, args: readonly string[]): Promise<GitOutcome> =>
  new Promise((resolve) => {
    execFile('git', [...args], { cwd, timeout: 3000 }, (error, stdout) => {
      resolve({ code: error === null ? 0 : (error.code ?? null), stdout: stdout.trim(), message: error?.message ?? '' });
    });
  });

// A non-zero exit (not a repo, no origin) is an answer; only a failure to run git is an error.
const gitOutput = (outcome: GitOutcome): Result<string | null, ProjectError> =>
  typeof outcome.code === 'string' || outcome.code === null ? err({ kind: 'git', message: outcome.message }) : ok(outcome.code === 0 && outcome.stdout !== '' ? outcome.stdout : null);

const exists = async (path: string): Promise<boolean> => (await fromPromise(access(path), String)).ok;

// A marker committed to the repository is repository content, not the user's opt-in.
const isUntracked = async (root: string): Promise<Result<boolean, ProjectError>> => {
  const outcome = await runGit(root, ['ls-files', '--error-unmatch', MARKER]);
  return typeof outcome.code === 'string' || outcome.code === null ? err({ kind: 'git', message: outcome.message }) : ok(outcome.code !== 0);
};

const hasOwnMarker = async (root: string, inGit: boolean): Promise<Result<boolean, ProjectError>> => {
  if (!(await exists(join(root, MARKER)))) return ok(false);
  return inGit ? isUntracked(root) : ok(true);
};

export const readProject = async (cwd: string): Promise<Result<Project, ProjectError>> => {
  const top = gitOutput(await runGit(cwd, ['rev-parse', '--show-toplevel']));
  if (!top.ok) return top;
  const root = top.value ?? cwd;
  const remote = gitOutput(await runGit(root, ['remote', 'get-url', 'origin']));
  if (!remote.ok) return remote;
  const marker = await hasOwnMarker(root, top.value !== null);
  if (!marker.ok) return marker;
  return ok({ key: projectKey(remote.value, root), root, hasMarker: marker.value });
};
