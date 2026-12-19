import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, describe, expect, it } from 'vitest';

import { assessPreflight } from './preflight.ts';
import { createProbe, gatherFacts, missingVarsOf, onPATH, REQUIRED_VARS, type Probe } from './gather.ts';

const ROOT = '/work/bot-2ch';
const ENV_ALL = { BOT2CH_D1_ID: 'id', BOT2CH_FILES_BUCKET: 'f', BOT2CH_BODIES_BUCKET: 'b', BOT2CH_DOMAINS: 'bbs.example.com' };

const fakeProbe = (files: Readonly<Record<string, string>> = {}, tools: readonly string[] = []): Probe => ({
  read: (path) => files[path] ?? '',
  exists: (path) => path in files,
  onPATH: (name) => tools.includes(name),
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

describe('gatherFacts', () => {
  const files = { [join(ROOT, 'mise.toml')]: 'node = "24.17.0"\npnpm = "10.21.0"\n', [join(ROOT, 'node_modules')]: '' };

  it('collects the facts without running anything', () => {
    expect(gatherFacts(ROOT, ENV_ALL, 'v24.17.0', fakeProbe(files, ['mise']))).toEqual({
      miseOnPATH: true,
      node: '24.17.0',
      wantedNode: '24.17.0',
      hasNodeModules: true,
      missingVars: [],
    });
  });

  it('takes the version as it comes when it has no leading v', () => {
    expect(gatherFacts(ROOT, {}, '24.0.0-dev', fakeProbe()).node).toBe('24.0.0-dev');
  });

  it('reports what is absent', () => {
    expect(gatherFacts(ROOT, {}, 'v22.1.0', fakeProbe())).toEqual({
      miseOnPATH: false,
      node: '22.1.0',
      wantedNode: '',
      hasNodeModules: false,
      missingVars: [...REQUIRED_VARS],
    });
  });

  it('reads the deployment values from apps/web/.env.deploy', () => {
    const probe = fakeProbe({ [join(ROOT, 'apps', 'web', '.env.deploy')]: 'BOT2CH_D1_ID=abc\nBOT2CH_DOMAINS=bbs.example.com\n' });
    expect(gatherFacts(ROOT, {}, 'v24.0.0', probe).missingVars).toEqual(['BOT2CH_FILES_BUCKET', 'BOT2CH_BODIES_BUCKET']);
  });

  it('never lets a value from the environment or .env.deploy reach the report', () => {
    const secret = 'sekret-value-123';
    const probe = fakeProbe({ [join(ROOT, 'apps', 'web', '.env.deploy')]: `BOT2CH_D1_ID=${secret}\nBOT2CH_DOMAINS=${secret}\n` });
    const facts = gatherFacts(ROOT, { BOT2CH_FILES_BUCKET: secret }, 'v22.0.0', probe);
    expect(JSON.stringify(facts)).not.toContain(secret);
    expect(assessPreflight(facts) ?? '').not.toContain(secret);
  });
});

describe('onPATH', () => {
  const dir = mkdtempSync(join(tmpdir(), 'bot2ch-path-'));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, 'mise'), '');

  it('finds a file in any PATH directory', () => {
    expect(onPATH(`/nonexistent/bot2ch:${dir}`, 'mise')).toBe(true);
  });

  it('is false when no directory has it, or PATH is unset', () => {
    expect(onPATH(`/nonexistent/bot2ch:${dir}`, 'pnpm')).toBe(false);
    mkdirSync(join(process.cwd(), 'Stryker was here!'), { recursive: true });
    writeFileSync(join(process.cwd(), 'Stryker was here!', 'mise'), '');
    expect(onPATH(undefined, 'mise')).toBe(false);
    expect(onPATH('', 'mise')).toBe(false);
  });

  it('does not read an empty PATH entry as the current directory', () => {
    writeFileSync(join(process.cwd(), 'mise'), '');
    expect(onPATH(':', 'mise')).toBe(false);
  });
});

describe('createProbe', () => {
  const dir = mkdtempSync(join(tmpdir(), 'bot2ch-probe-'));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, 'mise'), '');

  it('looks tools up on the PATH it is given', () => {
    const probe = createProbe({ PATH: dir });
    expect(probe.onPATH('mise')).toBe(true);
    expect(probe.onPATH('pnpm')).toBe(false);
  });

  it('reads files and checks existence without throwing', () => {
    const probe = createProbe({});
    const file = join(dir, 'a.txt');
    writeFileSync(file, 'hello');
    expect(probe.read(file)).toBe('hello');
    expect(probe.read(join(dir, 'missing.txt'))).toBe('');
    expect(probe.exists(file)).toBe(true);
    expect(probe.exists(join(dir, 'missing.txt'))).toBe(false);
  });
});
