import { execFile } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { parseMiseToml, type PreflightFacts } from './preflight.ts';
import { fromThrowable, type Result } from './result.ts';

/** Runs a command and returns its stdout, or an empty string when it failed, timed out or is not there. */
export type Run = (file: string, args: readonly string[], cwd: string, timeoutMs: number) => Promise<string>;

export type Probe = {
  readonly run: Run;
  /** The file's text, or an empty string when it cannot be read. */
  readonly read: (path: string) => string;
  readonly exists: (path: string) => boolean;
};

// The variables `cf deploy` has no usable default for; the others in apps/web/src/config/deployment.ts are optional.
export const REQUIRED_VARS = ['BOT2CH_D1_ID', 'BOT2CH_FILES_BUCKET', 'BOT2CH_BODIES_BUCKET', 'BOT2CH_DOMAINS'] as const;

export const COMMAND_TIMEOUT_MS = 1500;

const CF_BIN = join('apps', 'web', 'node_modules', '.bin', 'cf');
const DEPLOY_ENV_FILE = join('apps', 'web', '.env.deploy');
const PASS_THROUGH = ['PATH', 'HOME', 'USER', 'XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'CLOUDFLARE_API_TOKEN', 'CLOUDFLARE_ACCOUNT_ID'] as const;

/** An explicit environment: only what the probed tools need, so nothing else from the session leaks to them. */
export const toolEnv = (env: Readonly<Record<string, string | undefined>>): Record<string, string> =>
  PASS_THROUGH.reduce((acc, key) => {
    const value = env[key];
    return value === undefined ? acc : { ...acc, [key]: value };
  }, {});

export const parseVersion = (stdout: string): string | null => /\d+\.\d+\.\d+/.exec(stdout)?.[0] ?? null;

export const parseWhoami = (stdout: string): boolean | null => {
  const authenticated = /"authenticated"\s*:\s*(true|false)/.exec(stdout)?.[1];
  return authenticated === undefined ? null : authenticated === 'true';
};

// A set variable is NAME= followed by something other than nothing, whitespace or an empty pair of quotes.
const isSetIn = (text: string, name: string): boolean => new RegExp(`^\\s*(?:export\\s+)?${name}=[ \\t]*(?!(?:""|'')[ \\t]*$)\\S`, 'm').test(text);

/** A variable counts as set when the environment or apps/web/.env.deploy gives it a non-empty value. */
export const missingVarsOf = (env: Readonly<Record<string, string | undefined>>, deployFile: string): readonly string[] =>
  REQUIRED_VARS.filter((name) => (env[name] ?? '') === '' && !isSetIn(deployFile, name));

export const gatherFacts = async (root: string, env: Readonly<Record<string, string | undefined>>, probe: Probe): Promise<PreflightFacts> => {
  const run = (file: string, args: readonly string[]): Promise<string> => probe.run(file, args, root, COMMAND_TIMEOUT_MS);
  // Started together and awaited in turn: the slowest command, not their sum, bounds the wait.
  const miseRun = run('mise', ['--version']);
  const nodeRun = run('node', ['--version']);
  const pnpmRun = run('pnpm', ['--version']);
  const cfRun = run(join(root, CF_BIN), ['auth', 'whoami']);
  const [mise, node, pnpm, whoami] = [await miseRun, await nodeRun, await pnpmRun, await cfRun];
  return {
    mise: parseVersion(mise),
    node: parseVersion(node),
    pnpm: parseVersion(pnpm),
    wanted: parseMiseToml(probe.read(join(root, 'mise.toml'))),
    hasNodeModules: probe.exists(join(root, 'node_modules')),
    cfLoggedIn: parseWhoami(whoami),
    missingVars: missingVarsOf(env, probe.read(join(root, DEPLOY_ENV_FILE))),
  };
};

const readText = (path: string): string => {
  const read: Result<string, string> = fromThrowable(() => readFileSync(path, 'utf8'), String);
  return read.ok ? read.value : '';
};

const runCommand =
  (env: Readonly<Record<string, string | undefined>>): Run =>
  (file, args, cwd, timeoutMs) =>
    new Promise((resolve) => {
      execFile(file, [...args], { cwd, env: toolEnv(env), timeout: timeoutMs, encoding: 'utf8' }, (error, stdout) => resolve(error === null ? stdout : ''));
    });

export const createProbe = (env: Readonly<Record<string, string | undefined>>): Probe => ({ run: runCommand(env), read: readText, exists: existsSync });
