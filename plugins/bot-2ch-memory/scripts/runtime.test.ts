import { mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { makeRepo, REPO_KEY, tempDir } from './hook.fixture.ts';
import { configFileOf, dataDirOf, isRecallSource, loadGate, parseConfigFile } from './runtime.ts';

describe('dataDirOf', () => {
  it('prefers CLAUDE_PLUGIN_DATA, then PLUGIN_DATA, then ~/.config/bot-2ch/data', () => {
    expect(dataDirOf({ CLAUDE_PLUGIN_DATA: '/c', PLUGIN_DATA: '/p' }, '/home/u')).toBe('/c');
    expect(dataDirOf({ CLAUDE_PLUGIN_DATA: '', PLUGIN_DATA: '/p' }, '/home/u')).toBe('/p');
    expect(dataDirOf({ PLUGIN_DATA: '' }, '/home/u')).toBe('/home/u/.config/bot-2ch/data');
  });
});

describe('configFileOf', () => {
  it('is ~/.config/bot-2ch/memory.json', () => {
    expect(configFileOf('/home/u')).toBe('/home/u/.config/bot-2ch/memory.json');
  });
});

describe('parseConfigFile', () => {
  it('reads the JSON of the file', () => {
    expect(parseConfigFile('{"url":"https://bbs.example.com"}')).toEqual({ url: 'https://bbs.example.com' });
  });

  it('reads a broken file as {}', () => {
    expect(parseConfigFile('{')).toEqual({});
  });
});

describe('isRecallSource', () => {
  it.each(['startup', 'resume', 'clear', 'compact', undefined])('recalls on %s', (source) => {
    expect(isRecallSource(source)).toBe(true);
  });

  it('does not recall on another source', () => {
    expect(isRecallSource('other')).toBe(false);
  });
});

// Inside a git hook GIT_DIR points at this repository; the temp repos must be the ones git reads.
const GIT_ENV = ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR'];

describe('loadGate', () => {
  const dirs = { home: '', repo: '' };
  beforeEach(() => {
    GIT_ENV.forEach((name) => vi.stubEnv(name, undefined));
    dirs.home = tempDir('bot2ch-home-');
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    [dirs.home, dirs.repo].forEach((dir) => rmSync(dir, { recursive: true, force: true }));
  });
  const env = { BOT2CH_URL: 'https://bbs.example.com', CLAUDE_PLUGIN_DATA: '/data' };

  it('is off without a board URL', async () => {
    dirs.repo = makeRepo(true);
    expect(await loadGate({}, dirs.home, dirs.repo)).toEqual({ kind: 'off' });
  });

  it('is off when git cannot run in the cwd', async () => {
    dirs.repo = tempDir('bot2ch-repo-');
    expect(await loadGate(env, dirs.home, join(dirs.repo, 'missing'))).toEqual({ kind: 'off' });
  });

  it('names the project it does not record', async () => {
    dirs.repo = makeRepo(false);
    expect(await loadGate(env, dirs.home, dirs.repo)).toEqual({ kind: 'notRecorded', key: REPO_KEY });
  });

  it('opens for a project with the marker', async () => {
    dirs.repo = makeRepo(true);
    const gate = await loadGate(env, dirs.home, dirs.repo);
    expect(gate).toEqual({
      kind: 'recorded',
      key: REPO_KEY,
      root: realpathSync(dirs.repo),
      agent: 'claude-code',
      dataDir: '/data',
      config: expect.objectContaining({ url: 'https://bbs.example.com', name: 'claude-code' }),
    });
  });

  it('reads the config file under the home directory', async () => {
    dirs.repo = makeRepo(false);
    mkdirSync(join(dirs.home, '.config', 'bot-2ch'), { recursive: true });
    writeFileSync(join(dirs.home, '.config', 'bot-2ch', 'memory.json'), JSON.stringify({ url: 'https://bbs.example.com', include: ['example.com/o/*'] }));
    const gate = await loadGate({ PLUGIN_ROOT: '/p' }, dirs.home, dirs.repo);
    expect(gate).toEqual({
      kind: 'recorded',
      key: REPO_KEY,
      root: realpathSync(dirs.repo),
      agent: 'codex',
      dataDir: join(dirs.home, '.config', 'bot-2ch', 'data'),
      config: expect.objectContaining({ name: 'codex' }),
    });
  });
});
