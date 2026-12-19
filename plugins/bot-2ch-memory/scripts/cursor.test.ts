import { mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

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

describe('readSince', () => {
  it('is null before anything is saved', async () => {
    expect(await readSince(dirs.data, 'AbCdEfGhIj')).toBeNull();
  });

  it('is null for a broken file, a non-string value or an inherited key', async () => {
    writeFileSync(file(), '{');
    expect(await readSince(dirs.data, 'AbCdEfGhIj')).toBeNull();
    writeFileSync(file(), JSON.stringify({ AbCdEfGhIj: 3 }));
    expect(await readSince(dirs.data, 'AbCdEfGhIj')).toBeNull();
    writeFileSync(file(), '{}');
    expect(await readSince(dirs.data, 'toString')).toBeNull();
    writeFileSync(file(), 'null');
    expect(await readSince(dirs.data, 'AbCdEfGhIj')).toBeNull();
  });
});

describe('saveSince', () => {
  it('keeps one cursor per trip', async () => {
    expect(await saveSince(dirs.data, 'AbCdEfGhIj', 'c1')).toEqual(ok(undefined));
    expect(await saveSince(dirs.data, 'ZyXwVuTsRq', 'c2')).toEqual(ok(undefined));
    expect(await saveSince(dirs.data, 'AbCdEfGhIj', 'c3')).toEqual(ok(undefined));
    expect(await readSince(dirs.data, 'AbCdEfGhIj')).toBe('c3');
    expect(JSON.parse(readFileSync(file(), 'utf8'))).toEqual({ AbCdEfGhIj: 'c3', ZyXwVuTsRq: 'c2' });
  });

  it('creates the data dir 0700', async () => {
    const nested = join(dirs.data, 'a', 'b');
    expect(await saveSince(nested, 'AbCdEfGhIj', 'c1')).toEqual(ok(undefined));
    expect(await readSince(nested, 'AbCdEfGhIj')).toBe('c1');
    expect(statSync(nested).mode & 0o777).toBe(0o700);
  });

  it('replaces a broken file', async () => {
    writeFileSync(file(), '[1]');
    await saveSince(dirs.data, 'AbCdEfGhIj', 'c1');
    expect(JSON.parse(readFileSync(file(), 'utf8'))).toEqual({ AbCdEfGhIj: 'c1' });
  });

  it('reports an IO failure as a value', async () => {
    mkdirSync(file());
    expect(await saveSince(dirs.data, 'AbCdEfGhIj', 'c1')).toEqual({ ok: false, error: { kind: 'io', message: expect.stringContaining('EISDIR') } });
    expect(statSync(file()).isDirectory()).toBe(true);
  });
});
