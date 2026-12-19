import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterEach, describe, expect, it } from 'vitest';

const PLUGIN_ROOT = dirname(dirname(fileURLToPath(import.meta.url)));

const commandsOf = (file: string): readonly string[] => {
  const text = readFileSync(file, 'utf8');
  return [...text.matchAll(/"command":\s*"((?:[^"\\]|\\.)*)"/g)].map((match) => JSON.parse(`"${match[1] ?? ''}"`) as string);
};

const dirs: string[] = [];
afterEach(() => {
  dirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true }));
});

describe('hooks.json', () => {
  const commands = commandsOf(join(PLUGIN_ROOT, 'hooks', 'hooks.json'));

  it('has a command for every hook', () => {
    expect(commands).toHaveLength(1);
  });

  // Claude Code runs a command hook with sh -c; without node on PATH the hook must still exit 0, silently.
  it.each(commands)('exits 0 and prints nothing without node: %s', (command) => {
    const empty = mkdtempSync(join(tmpdir(), 'bot2ch-deploy-nonode-'));
    dirs.push(empty);
    const run = spawnSync('/bin/sh', ['-c', command], { env: { PATH: empty, CLAUDE_PLUGIN_ROOT: PLUGIN_ROOT }, input: '', encoding: 'utf8' });
    expect({ status: run.status, stdout: run.stdout, stderr: run.stderr }).toEqual({ status: 0, stdout: '', stderr: '' });
  });
});
