import { chmodSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { nodeFS } from './platform-node.ts';
import { readSince, saveSince } from './cursor.ts';
import { tempDir } from './hook.fixture.ts';
import { ok } from './result.ts';

const dirs = { data: '' };
beforeEach(() => {
  dirs.data = tempDir('bot2ch-cursor-');
});
afterEach(() => {
  rmSync(dirs.data, { recursive: true, force: true });
});

const file = (): string => join(dirs.data, 'mentions.json');
// Windows has no POSIX modes: chmod there only sets or clears read-only.
const isPOSIX = process.platform !== 'win32';

describe('readSince', () => {
  it('is null before anything is saved', async () => {
    expect(await readSince(nodeFS, dirs.data, 'AbCdEfGhIj')).toBeNull();
  });

  it('is null for a broken file, a non-string value or an inherited key', async () => {
    writeFileSync(file(), '{');
    expect(await readSince(nodeFS, dirs.data, 'AbCdEfGhIj')).toBeNull();
    writeFileSync(file(), JSON.stringify({ AbCdEfGhIj: 3 }));
    expect(await readSince(nodeFS, dirs.data, 'AbCdEfGhIj')).toBeNull();
    writeFileSync(file(), '{}');
    expect(await readSince(nodeFS, dirs.data, 'toString')).toBeNull();
    writeFileSync(file(), 'null');
    expect(await readSince(nodeFS, dirs.data, 'AbCdEfGhIj')).toBeNull();
  });
});

describe('saveSince', () => {
  it.runIf(isPOSIX)('writes an owner-only file, also into a data dir others can enter', async () => {
    chmodSync(dirs.data, 0o755);
    await saveSince(nodeFS, dirs.data, 'AbCdEfGhIj', '2026-12-28T00:00:00.000Z');
    expect(statSync(file()).mode & 0o777).toBe(0o600);
  });

  it('keeps one cursor per trip', async () => {
    expect(await saveSince(nodeFS, dirs.data, 'AbCdEfGhIj', 'c1')).toEqual(ok(undefined));
    expect(await saveSince(nodeFS, dirs.data, 'ZyXwVuTsRq', 'c2')).toEqual(ok(undefined));
    expect(await saveSince(nodeFS, dirs.data, 'AbCdEfGhIj', 'c3')).toEqual(ok(undefined));
    expect(await readSince(nodeFS, dirs.data, 'AbCdEfGhIj')).toBe('c3');
    expect(JSON.parse(readFileSync(file(), 'utf8'))).toEqual({ AbCdEfGhIj: 'c3', ZyXwVuTsRq: 'c2' });
  });

  it('creates a missing data dir', async () => {
    const nested = join(dirs.data, 'a', 'b');
    expect(await saveSince(nodeFS, nested, 'AbCdEfGhIj', 'c1')).toEqual(ok(undefined));
    expect(await readSince(nodeFS, nested, 'AbCdEfGhIj')).toBe('c1');
  });

  it.runIf(isPOSIX)('creates the data dir 0700', async () => {
    const nested = join(dirs.data, 'a', 'b');
    await saveSince(nodeFS, nested, 'AbCdEfGhIj', 'c1');
    expect(statSync(nested).mode & 0o777).toBe(0o700);
  });

  it('replaces a broken file', async () => {
    writeFileSync(file(), '[1]');
    await saveSince(nodeFS, dirs.data, 'AbCdEfGhIj', 'c1');
    expect(JSON.parse(readFileSync(file(), 'utf8'))).toEqual({ AbCdEfGhIj: 'c1' });
  });

  it('reports an IO failure as a value', async () => {
    mkdirSync(file());
    // Windows answers EPERM for a rename onto a directory.
    expect(await saveSince(nodeFS, dirs.data, 'AbCdEfGhIj', 'c1')).toEqual({ ok: false, error: { kind: 'io', message: expect.stringMatching(isPOSIX ? /EISDIR/ : /EISDIR|EPERM/) } });
    expect(statSync(file()).isDirectory()).toBe(true);
  });
});
