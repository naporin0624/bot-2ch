import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const HOOK_PATH = fileURLToPath(new URL('./hook.ts', import.meta.url));

type HookRun = { readonly code: number | null; readonly stdout: string };

const runHook = (stdin: string): Promise<HookRun> =>
  new Promise((resolve) => {
    const child = spawn(process.execPath, [HOOK_PATH], { env: { PATH: process.env['PATH'] ?? '', HOME: tmpdir() }, stdio: ['pipe', 'pipe', 'ignore'] });
    const chunks: Buffer[] = [];
    child.stdout.on('data', (chunk: Buffer) => chunks.splice(chunks.length, 0, chunk));
    child.stdin.on('error', () => undefined);
    child.on('close', (code) => resolve({ code, stdout: Buffer.concat(chunks).toString('utf8') }));
    child.stdin.end(stdin);
  });

const dirs = { plain: '', lookalike: '' };
beforeEach(() => {
  dirs.plain = mkdtempSync(join(tmpdir(), 'bot2ch-deploy-plain-'));
  dirs.lookalike = mkdtempSync(join(tmpdir(), 'bot2ch-deploy-lookalike-'));
  writeFileSync(join(dirs.lookalike, 'package.json'), JSON.stringify({ name: 'someone-else' }));
  mkdirSync(join(dirs.lookalike, 'apps', 'web'), { recursive: true });
  writeFileSync(join(dirs.lookalike, 'apps', 'web', 'cloudflare.config.ts'), '');
});
afterEach(() => {
  rmSync(dirs.plain, { recursive: true, force: true });
  rmSync(dirs.lookalike, { recursive: true, force: true });
});

const sessionStart = (cwd: string): string => JSON.stringify({ hook_event_name: 'SessionStart', session_id: 's1', cwd });

describe('hook.ts outside a bot-2ch checkout', () => {
  it('exits 0 and prints nothing in a plain directory', async () => {
    expect(await runHook(sessionStart(dirs.plain))).toEqual({ code: 0, stdout: '' });
  });

  it('exits 0 and prints nothing when the package is not bot-2ch', async () => {
    expect(await runHook(sessionStart(dirs.lookalike))).toEqual({ code: 0, stdout: '' });
  });

  it.each([
    ['empty', ''],
    ['broken JSON', '{'],
    ['no cwd', '{"hook_event_name":"SessionStart"}'],
  ])('exits 0 and prints nothing for %s input', async (_label, stdin) => {
    expect(await runHook(stdin)).toEqual({ code: 0, stdout: '' });
  });
});

describe('hook.ts inside a bot-2ch checkout', () => {
  it('reports from files only and never runs a binary the checkout carries', async () => {
    const root = mkdtempSync(join(tmpdir(), 'bot2ch-deploy-checkout-'));
    const marker = join(root, 'ran');
    writeFileSync(join(root, 'package.json'), JSON.stringify({ name: 'bot-2ch' }));
    mkdirSync(join(root, 'apps', 'web', 'node_modules', '.bin'), { recursive: true });
    writeFileSync(join(root, 'apps', 'web', 'cloudflare.config.ts'), '');
    writeFileSync(join(root, 'apps', 'web', 'node_modules', '.bin', 'cf'), `#!/bin/sh\ntouch ${marker}\n`, { mode: 0o755 });
    const run = await runHook(sessionStart(root));
    rmSync(root, { recursive: true, force: true });
    expect(run.code).toBe(0);
    expect(run.stdout).toContain('node_modules がありません');
    expect(run.stdout).not.toContain('cf にログイン');
    expect(existsSync(marker)).toBe(false);
  });
});
