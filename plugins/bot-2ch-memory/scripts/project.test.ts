import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { readProject } from './project.ts';

const dirs: string[] = [];
const tmp = (): string => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'bot2ch-project-')));
  dirs.push(dir);
  return dir;
};
const git = (cwd: string, ...args: string[]): void => {
  execFileSync('git', args, { cwd, stdio: 'ignore' });
};

afterEach(() => {
  dirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true }));
});

describe('readProject', () => {
  it('reads the root, the key and the marker from a subdirectory', async () => {
    const root = tmp();
    git(root, 'init', '-q');
    git(root, 'remote', 'add', 'origin', 'git@example.com:o/r.git');
    writeFileSync(join(root, '.bot2ch-memory'), '');
    const sub = join(root, 'a', 'b');
    mkdirSync(sub, { recursive: true });
    expect(await readProject(sub)).toEqual({ ok: true, value: { key: 'example.com/o/r', root, hasMarker: true } });
  });

  it('ignores a marker committed to the repository', async () => {
    const root = tmp();
    git(root, 'init', '-q');
    writeFileSync(join(root, '.bot2ch-memory'), '');
    git(root, 'add', '.bot2ch-memory');
    git(root, '-c', 'commit.gpgsign=false', '-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-q', '-m', 'marker');
    expect(await readProject(root)).toMatchObject({ ok: true, value: { hasMarker: false } });
  });

  it('ignores a marker that is only staged', async () => {
    const root = tmp();
    git(root, 'init', '-q');
    writeFileSync(join(root, '.bot2ch-memory'), '');
    git(root, 'add', '.bot2ch-memory');
    expect(await readProject(root)).toMatchObject({ ok: true, value: { hasMarker: false } });
  });

  it('fails closed when git cannot read the index', async () => {
    const root = tmp();
    git(root, 'init', '-q');
    writeFileSync(join(root, '.bot2ch-memory'), '');
    writeFileSync(join(root, '.git', 'index'), 'garbage');
    expect(await readProject(root)).toMatchObject({ value: { hasMarker: false } });
  });

  it('returns an error once the shared deadline has passed', async () => {
    const root = tmp();
    git(root, 'init', '-q');
    expect((await readProject(root, 0)).ok).toBe(false);
  });

  it('has no marker when the file is absent', async () => {
    const root = tmp();
    git(root, 'init', '-q');
    git(root, 'remote', 'add', 'origin', 'https://example.com/o/r');
    expect(await readProject(root)).toEqual({ ok: true, value: { key: 'example.com/o/r', root, hasMarker: false } });
  });

  it('uses the directory name when there is no origin', async () => {
    const root = tmp();
    git(root, 'init', '-q');
    const result = await readProject(root);
    expect(result).toEqual({ ok: true, value: { key: root.split('/').pop(), root, hasMarker: false } });
  });

  it('uses cwd as the root outside a git repository', async () => {
    const dir = tmp();
    writeFileSync(join(dir, '.bot2ch-memory'), '');
    expect(await readProject(dir)).toEqual({ ok: true, value: { key: dir.split('/').pop(), root: dir, hasMarker: true } });
  });

  it('returns an error when the cwd does not exist', async () => {
    const result = await readProject(join(tmp(), 'missing'));
    expect(result.ok).toBe(false);
  });
});
