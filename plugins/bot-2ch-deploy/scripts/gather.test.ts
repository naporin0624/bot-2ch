import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, describe, expect, it } from 'vitest';

import { COMMAND_TIMEOUT_MS, createProbe, gatherFacts, missingVarsOf, parseVersion, parseWhoami, REQUIRED_VARS, toolEnv, type Probe } from './gather.ts';

const ROOT = '/work/bot-2ch';
const CF = join(ROOT, 'apps', 'web', 'node_modules', '.bin', 'cf');

type Calls = { file: string; args: readonly string[]; cwd: string; timeoutMs: number }[];

const fakeProbe = (outputs: Readonly<Record<string, string>>, files: Readonly<Record<string, string>> = {}): { probe: Probe; calls: Calls } => {
  const calls: Calls = [];
  const probe: Probe = {
    run: (file, args, cwd, timeoutMs) => {
      calls.push({ file, args, cwd, timeoutMs });
      return Promise.resolve(outputs[file] ?? '');
    },
    read: (path) => files[path] ?? '',
    exists: (path) => path in files,
  };
  return { probe, calls };
};

const ENV_ALL = { BOT2CH_D1_ID: 'id', BOT2CH_FILES_BUCKET: 'f', BOT2CH_BODIES_BUCKET: 'b', BOT2CH_DOMAINS: 'bbs.example.com' };

describe('parseVersion', () => {
  it('finds a version in the output', () => {
    expect(parseVersion('v24.17.0\n')).toBe('24.17.0');
    expect(parseVersion('10.21.0')).toBe('10.21.0');
    expect(parseVersion('mise 2026.12.10 macos')).toBe('2026.12.10');
  });

  it('returns null when there is none', () => {
    expect(parseVersion('')).toBeNull();
    expect(parseVersion('boom 1.2')).toBeNull();
  });
});

describe('parseWhoami', () => {
  it('reads authenticated from the JSON', () => {
    expect(parseWhoami('{"authenticated": true}')).toBe(true);
    expect(parseWhoami('{"authenticated": false, "error": "Not logged in"}')).toBe(false);
  });

  it('reads the pretty-printed output of cf', () => {
    expect(parseWhoami('{\n  "authenticated": true,\n  "email": "a@example.com"\n}')).toBe(true);
    expect(parseWhoami('{\n  "authenticated" :  false\n}')).toBe(false);
  });

  it.each([[''], ['not json'], ['null'], ['{}'], ['{"authenticated":"yes"}'], ['{"authenticated":null}']])('is null for %j', (stdout) => {
    expect(parseWhoami(stdout)).toBeNull();
  });
});

describe('missingVarsOf', () => {
  it('lists every required variable that is unset or empty', () => {
    expect(missingVarsOf({}, '')).toEqual([...REQUIRED_VARS]);
    expect(missingVarsOf({ ...ENV_ALL, BOT2CH_DOMAINS: '' }, '')).toEqual(['BOT2CH_DOMAINS']);
    expect(missingVarsOf(ENV_ALL, '')).toEqual([]);
  });

  it('counts variables with a value in apps/web/.env.deploy', () => {
    const file = ['export BOT2CH_D1_ID=abc', '  export   BOT2CH_FILES_BUCKET="files"', 'BOT2CH_BODIES_BUCKET=', "BOT2CH_DOMAINS=''"].join('\n');
    expect(missingVarsOf({}, file)).toEqual(['BOT2CH_BODIES_BUCKET', 'BOT2CH_DOMAINS']);
  });

  it.each([
    ['a comment', '# BOT2CH_D1_ID=abc'],
    ['an empty double-quoted value', 'BOT2CH_D1_ID=""'],
    ['an empty value padded with spaces', 'BOT2CH_D1_ID=  ""  '],
    ['a blank value followed by another line', 'BOT2CH_D1_ID=   \nOTHER=x'],
    ['a longer name', 'BOT2CH_D1_ID_EXTRA=abc'],
    ['a prefixed name', 'XBOT2CH_D1_ID=abc'],
  ])('does not count %s', (_label, file) => {
    expect(missingVarsOf({ ...ENV_ALL, BOT2CH_D1_ID: '' }, file)).toEqual(['BOT2CH_D1_ID']);
  });

  it.each([['BOT2CH_D1_ID=abc'], ['BOT2CH_D1_ID= abc'], ['BOT2CH_D1_ID=\tabc'], ['BOT2CH_D1_ID="abc"'], ['A=1\nBOT2CH_D1_ID=abc\nB=2'], ["BOT2CH_D1_ID=''x"]])('counts %j', (file) => {
    expect(missingVarsOf({ ...ENV_ALL, BOT2CH_D1_ID: '' }, file)).toEqual([]);
  });
});

describe('toolEnv', () => {
  it('passes only what the tools need', () => {
    const all = { PATH: '/bin', HOME: '/h', USER: 'u', XDG_CONFIG_HOME: '/c', XDG_DATA_HOME: '/d', CLOUDFLARE_API_TOKEN: 't', CLOUDFLARE_ACCOUNT_ID: 'a' };
    expect(toolEnv({ ...all, BOT2CH_MEMORY_SECRET: 's' })).toStrictEqual(all);
  });

  it('leaves out what is unset', () => {
    expect(toolEnv({ PATH: '/bin', HOME: undefined })).toStrictEqual({ PATH: '/bin' });
  });
});

describe('gatherFacts', () => {
  const files = { [join(ROOT, 'mise.toml')]: 'node = "24.17.0"\npnpm = "10.21.0"\n', [join(ROOT, 'node_modules')]: '', [CF]: '' };

  it('collects every fact from the tools and files', async () => {
    const { probe, calls } = fakeProbe({ mise: '2026.12.1', node: 'v24.17.0\n', pnpm: '10.21.0\n', [CF]: '{"authenticated": true}' }, files);
    expect(await gatherFacts(ROOT, ENV_ALL, probe)).toEqual({
      mise: '2026.12.1',
      node: '24.17.0',
      pnpm: '10.21.0',
      wanted: { node: '24.17.0', pnpm: '10.21.0' },
      hasNodeModules: true,
      cfLoggedIn: true,
      missingVars: [],
    });
    expect(calls).toHaveLength(4);
    expect(calls.every((call) => call.cwd === ROOT && call.timeoutMs === COMMAND_TIMEOUT_MS)).toBe(true);
    expect(calls.map(({ file, args }) => [file, ...args])).toEqual([
      ['mise', '--version'],
      ['node', '--version'],
      ['pnpm', '--version'],
      [CF, 'auth', 'whoami'],
    ]);
  });

  it('turns a failed command into a null fact', async () => {
    const { probe } = fakeProbe({}, {});
    expect(await gatherFacts(ROOT, {}, probe)).toEqual({
      mise: null,
      node: null,
      pnpm: null,
      wanted: { node: '', pnpm: '' },
      hasNodeModules: false,
      cfLoggedIn: null,
      missingVars: [...REQUIRED_VARS],
    });
  });

  it('reads the deployment values from apps/web/.env.deploy', async () => {
    const { probe } = fakeProbe({}, { [join(ROOT, 'apps', 'web', '.env.deploy')]: 'BOT2CH_D1_ID=abc\nBOT2CH_DOMAINS=bbs.example.com\n' });
    expect((await gatherFacts(ROOT, {}, probe)).missingVars).toEqual(['BOT2CH_FILES_BUCKET', 'BOT2CH_BODIES_BUCKET']);
  });
});

describe('createProbe', () => {
  const dir = mkdtempSync(join(tmpdir(), 'bot2ch-probe-'));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  const probe = createProbe({ PATH: process.env['PATH'] });

  it('returns stdout of a command that succeeds', async () => {
    expect(await probe.run('node', ['--version'], process.cwd(), 5000)).toMatch(/^v\d+\./);
    expect(await probe.run('node', ['-p', '"a" + "b"'], process.cwd(), 5000)).toBe('ab\n');
  });

  it('returns an empty string for a missing command and for a failing one', async () => {
    expect(await probe.run('bot2ch-no-such-command', [], process.cwd(), 5000)).toBe('');
    expect(await probe.run('node', ['-e', 'console.log("out");process.exit(3)'], process.cwd(), 5000)).toBe('');
  });

  it('returns an empty string when the command outlives its timeout', async () => {
    expect(await probe.run('node', ['-e', 'setTimeout(() => console.log("late"), 1500)'], process.cwd(), 100)).toBe('');
  });

  it('runs in the given directory', async () => {
    expect(await probe.run('node', ['-p', 'process.cwd()'], dir, 5000)).toBe(`${realpathSync(dir)}\n`);
  });

  it('hands the command only the explicit environment', async () => {
    process.env['BOT2CH_PROBE_LEAK'] = 'leaked';
    expect(await probe.run('node', ['-p', 'String(process.env.BOT2CH_PROBE_LEAK)'], process.cwd(), 5000)).toBe('undefined\n');
    delete process.env['BOT2CH_PROBE_LEAK'];
  });

  it('reads files and checks existence without throwing', () => {
    const file = join(dir, 'a.txt');
    writeFileSync(file, 'hello');
    expect(probe.read(file)).toBe('hello');
    expect(probe.read(join(dir, 'missing.txt'))).toBe('');
    expect(probe.exists(file)).toBe(true);
    expect(probe.exists(join(dir, 'missing.txt'))).toBe(false);
  });
});
