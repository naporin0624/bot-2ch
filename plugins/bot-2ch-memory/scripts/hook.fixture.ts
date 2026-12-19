import { execFileSync, spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const HOOK_PATH = fileURLToPath(new URL('./hook.ts', import.meta.url));

export type HookRun = { readonly code: number | null; readonly stdout: string };

type Env = Readonly<Record<string, string>>;

const ignore = (): void => undefined;

// Only what the hook needs: this session's CLAUDE_PLUGIN_*, BOT2CH_* or GIT_DIR must not reach it.
export const baseEnv = (home: string, dataDir: string): Env => ({ PATH: process.env['PATH'] ?? '', HOME: home, CLAUDE_PLUGIN_DATA: dataDir });

/** stdin null leaves the pipe open, as an agent that never closes it would. */
export const runHook = (stdin: string | Buffer | null, env: Env): Promise<HookRun> =>
  new Promise((resolve) => {
    const child = spawn(process.execPath, [HOOK_PATH], { env, stdio: ['pipe', 'pipe', 'ignore'] });
    const chunks: Buffer[] = [];
    child.stdout.on('data', (chunk: Buffer) => {
      chunks.splice(chunks.length, 0, chunk);
    });
    child.stdin.on('error', ignore);
    child.on('close', (code) => resolve({ code, stdout: Buffer.concat(chunks).toString('utf8') }));
    if (stdin !== null) child.stdin.end(stdin);
  });

export const tempDir = (prefix: string): string => mkdtempSync(join(tmpdir(), prefix));

const git = (cwd: string, args: readonly string[]): void => {
  execFileSync('git', [...args], { cwd, env: { PATH: process.env['PATH'] ?? '', HOME: cwd }, stdio: 'ignore' });
};

/** A git repository with origin git@example.com:o/r.git; the marker is left untracked when asked for. */
export const makeRepo = (marker: boolean): string => {
  const root = tempDir('bot2ch-repo-');
  git(root, ['init', '-q']);
  git(root, ['remote', 'add', 'origin', 'git@example.com:o/r.git']);
  mkdirSync(join(root, 'src'));
  if (marker) writeFileSync(join(root, '.bot2ch-memory'), '');
  return root;
};

export const REPO_KEY = 'example.com/o/r';
