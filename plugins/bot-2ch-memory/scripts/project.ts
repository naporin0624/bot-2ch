import { execFile } from 'node:child_process';
import { access } from 'node:fs/promises';
import { join } from 'node:path';

import { projectKey } from './config.ts';
import { err, fromPromise, ok } from './result.ts';
import type { Result } from './result.ts';

export type ProjectError = { readonly kind: 'git'; readonly message: string };

type Project = { readonly key: string; readonly root: string; readonly hasMarker: boolean };

type GitOutcome = { readonly code: number | string | null; readonly stdout: string; readonly message: string };

type RunGit = (cwd: string, args: readonly string[]) => Promise<GitOutcome>;

const MARKER = '.bot2ch-memory';

const DEFAULT_TIMEOUT_MS = 1500;

// An agent launched from a git hook inherits these; git must read the cwd's repository, not the hook's.
const REPOSITORY_ENV: ReadonlySet<string> = new Set(['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR', 'GIT_OBJECT_DIRECTORY']);

const gitEnv = (): NodeJS.ProcessEnv => Object.fromEntries(Object.entries(process.env).filter(([name]) => !REPOSITORY_ENV.has(name)));

// Every call shares the one deadline, so the calls together never outlast it.
const makeRunGit =
  (deadline: number): RunGit =>
  (cwd, args) =>
    new Promise((resolve) => {
      const timeout = Math.max(1, deadline - Date.now());
      execFile('git', [...args], { cwd, timeout, env: gitEnv() }, (error, stdout) => {
        resolve({ code: error === null ? 0 : (error.code ?? null), stdout: stdout.trim(), message: error?.message ?? '' });
      });
    });

// A non-zero exit (not a repo, no origin) is an answer; only a failure to run git is an error.
const gitOutput = (outcome: GitOutcome): Result<string | null, ProjectError> =>
  typeof outcome.code === 'string' || outcome.code === null ? err({ kind: 'git', message: outcome.message }) : ok(outcome.code === 0 && outcome.stdout !== '' ? outcome.stdout : null);

const exists = async (path: string): Promise<boolean> => (await fromPromise(access(path), String)).ok;

// Only exit 1 means "not tracked"; any other failure must not opt the user in.
// A marker committed to the repository is repository content, not the user's opt-in.
const isUntracked = async (runGit: RunGit, root: string): Promise<Result<boolean, ProjectError>> => {
  const outcome = await runGit(root, ['ls-files', '--error-unmatch', MARKER]);
  return typeof outcome.code === 'string' || outcome.code === null ? err({ kind: 'git', message: outcome.message }) : ok(outcome.code === 1);
};

// Outside git (an unpacked archive, or a repository git refuses to read) nothing says the file is the user's own.
const hasOwnMarker = async (runGit: RunGit, root: string, inGit: boolean): Promise<Result<boolean, ProjectError>> => {
  if (!inGit || !(await exists(join(root, MARKER)))) return ok(false);
  return isUntracked(runGit, root);
};

export const readProject = async (cwd: string, timeoutMS: number = DEFAULT_TIMEOUT_MS): Promise<Result<Project, ProjectError>> => {
  const runGit = makeRunGit(Date.now() + timeoutMS);
  const top = gitOutput(await runGit(cwd, ['rev-parse', '--show-toplevel']));
  if (!top.ok) return top;
  const root = top.value ?? cwd;
  const remote = gitOutput(await runGit(root, ['remote', 'get-url', 'origin']));
  if (!remote.ok) return remote;
  const marker = await hasOwnMarker(runGit, root, top.value !== null);
  if (!marker.ok) return marker;
  return ok({ key: projectKey(remote.value, root), root, hasMarker: marker.value });
};
