import { rmSync } from 'node:fs';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { baseEnv, makeRepo, REPO_KEY, runHook, tempDir } from './hook.fixture.ts';
import { notRecordedNotice } from './recall.ts';

// Nothing listens here: a hook that reached the network would fail, not hang.
const DEAD_URL = 'http://127.0.0.1:9';

const dirs = { home: '', data: '', repo: '' };
beforeEach(() => {
  dirs.home = tempDir('bot2ch-home-');
  dirs.data = tempDir('bot2ch-data-');
  dirs.repo = makeRepo(false);
});
afterEach(() => {
  [dirs.home, dirs.data, dirs.repo].forEach((dir) => rmSync(dir, { recursive: true, force: true }));
});

const env = (extra: Readonly<Record<string, string>> = {}) => ({ ...baseEnv(dirs.home, dirs.data), BOT2CH_URL: DEAD_URL, ...extra });

const sessionStart = (extra: object = {}): string => JSON.stringify({ hook_event_name: 'SessionStart', session_id: 's1', cwd: dirs.repo, source: 'startup', ...extra });

describe('hook.ts fails open on whatever stdin brings', () => {
  it.each([
    ['empty', ''],
    ['broken JSON', '{'],
  ])('exits 0 and prints nothing for %s input', async (_label, stdin) => {
    expect(await runHook(stdin, env())).toEqual({ code: 0, stdout: '' });
  });

  it('drops a 10 MiB input instead of reading it as an event', async () => {
    const huge = sessionStart({ pad: 'x'.repeat(10 * 1024 * 1024) });
    expect(await runHook(huge, env())).toEqual({ code: 0, stdout: '' });
  });
});

describe('hook.ts stops on its own', () => {
  it('exits 0 within the 4 s bound when stdin never closes', async () => {
    const started = Date.now();
    expect(await runHook(null, env())).toEqual({ code: 0, stdout: '' });
    expect(Date.now() - started).toBeGreaterThanOrEqual(3900);
    expect(Date.now() - started).toBeLessThan(4800);
  }, 10_000);
});

describe('hook.ts gates', () => {
  it('prints only the not-recorded notice at SessionStart in a project without the marker', async () => {
    expect(await runHook(sessionStart(), env())).toEqual({ code: 0, stdout: `${notRecordedNotice(REPO_KEY)}\n` });
  });

  it('prints nothing for the other events in a project without the marker', async () => {
    const prompt = JSON.stringify({ hook_event_name: 'UserPromptSubmit', session_id: 's1', cwd: dirs.repo, prompt: 'hello' });
    expect(await runHook(prompt, env())).toEqual({ code: 0, stdout: '' });
  });

  it('does nothing when BOT2CH_MEMORY_DISABLED=1', async () => {
    expect(await runHook(sessionStart(), env({ BOT2CH_MEMORY_DISABLED: '1' }))).toEqual({ code: 0, stdout: '' });
  });

  it('stays silent when no board URL is configured', async () => {
    expect(await runHook(sessionStart(), baseEnv(dirs.home, dirs.data))).toEqual({ code: 0, stdout: '' });
  });
});
