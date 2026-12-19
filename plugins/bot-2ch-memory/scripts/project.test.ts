import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { readProject } from './project.ts';

const dirs: string[] = [];
const tmp = (): string => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'bot2ch-project-')));
  dirs.push(dir);
  return dir;
};
// An explicit env: under a git hook the inherited GIT_DIR would point these commands at this repository.
const git = (cwd: string, ...args: string[]): void => {
  execFileSync('git', args, { cwd, stdio: 'ignore', env: { PATH: process.env['PATH'] ?? '', HOME: cwd } });
};

afterEach(() => {
  vi.unstubAllEnvs();
  dirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true }));
});

describe('readProject', () => {
  // Each variable aimed so that, if git honoured it, the cwd's repository would read differently.
  const elsewhereFor = (name: string, elsewhere: string): string => {
    switch (name) {
      case 'GIT_WORK_TREE':
        return elsewhere;
      case 'GIT_INDEX_FILE':
        return join(elsewhere, '.git', 'index');
      case 'GIT_OBJECT_DIRECTORY':
        return join(elsewhere, 'missing-objects');
      default:
        return join(elsewhere, '.git');
    }
  };

  it.each(['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR', 'GIT_OBJECT_DIRECTORY'])('reads the repository of the cwd even when %s points elsewhere', async (name) => {
    const elsewhere = tmp();
    git(elsewhere, 'init', '-q');
    git(elsewhere, 'remote', 'add', 'origin', 'git@example.com:other/repo.git');
    writeFileSync(join(elsewhere, '.bot2ch-memory'), '');
    git(elsewhere, 'add', '.bot2ch-memory');
    const root = tmp();
    git(root, 'init', '-q');
    git(root, 'remote', 'add', 'origin', 'git@example.com:o/r.git');
    writeFileSync(join(root, '.bot2ch-memory'), '');
    vi.stubEnv(name, elsewhereFor(name, elsewhere));
    expect(await readProject(root)).toEqual({ ok: true, value: { key: 'example.com/o/r', root, hasMarker: true } });
  });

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

  it('uses cwd as the root outside a git repository, where a marker does not count', async () => {
    const dir = tmp();
    writeFileSync(join(dir, '.bot2ch-memory'), '');
    expect(await readProject(dir)).toEqual({ ok: true, value: { key: dir.split('/').pop(), root: dir, hasMarker: false } });
  });

  it('ignores a committed marker when git refuses the repository as owned by someone else', async () => {
    const root = tmp();
    git(root, 'init', '-q');
    writeFileSync(join(root, '.bot2ch-memory'), '');
    git(root, 'add', '.bot2ch-memory');
    git(root, '-c', 'commit.gpgsign=false', '-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-q', '-m', 'marker');
    // No global or system config, so no safe.directory can let the repository through.
    vi.stubEnv('GIT_TEST_ASSUME_DIFFERENT_OWNER', '1');
    vi.stubEnv('GIT_CONFIG_GLOBAL', '/dev/null');
    vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1');
    expect(await readProject(root)).toEqual({ ok: true, value: { key: root.split('/').pop(), root, hasMarker: false } });
  });

  it('returns an error when the cwd does not exist', async () => {
    expect(await readProject(join(tmp(), 'missing'))).toEqual({ ok: false, error: { kind: 'git', message: expect.stringContaining('ENOENT') } });
  });

  describe('with a git that misbehaves', () => {
    const REAL_GIT = execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();

    // A git on a PATH of its own: it runs the real one, except for the command a case names.
    const fakeGit = (cases: string): void => {
      const bin = tmp();
      writeFileSync(join(bin, 'git'), `#!/bin/sh\ncase "$1" in\n${cases}\nesac\nexec ${REAL_GIT} "$@"\n`, { mode: 0o755 });
      vi.stubEnv('PATH', bin);
    };

    const repoWithMarker = (): string => {
      const root = tmp();
      git(root, 'init', '-q');
      git(root, 'remote', 'add', 'origin', 'git@example.com:o/r.git');
      writeFileSync(join(root, '.bot2ch-memory'), '');
      return root;
    };

    it('fails when git dies while finding the root', async () => {
      const root = repoWithMarker();
      fakeGit('  rev-parse) kill -9 $$ ;;');
      expect(await readProject(root)).toEqual({ ok: false, error: { kind: 'git', message: expect.stringContaining('rev-parse') } });
    });

    it('fails when git dies while reading the origin', async () => {
      const root = repoWithMarker();
      fakeGit('  remote) kill -9 $$ ;;');
      expect(await readProject(root)).toEqual({ ok: false, error: { kind: 'git', message: expect.stringContaining('remote get-url origin') } });
    });

    it('fails when git dies while checking the marker', async () => {
      const root = repoWithMarker();
      fakeGit('  ls-files) kill -9 $$ ;;');
      expect(await readProject(root)).toEqual({ ok: false, error: { kind: 'git', message: expect.stringContaining('ls-files') } });
    });

    it('fails when the marker check overflows the output buffer', async () => {
      const root = repoWithMarker();
      fakeGit('  ls-files) /usr/bin/head -c 2000000 /dev/zero; exit 0 ;;');
      expect(await readProject(root)).toEqual({ ok: false, error: { kind: 'git', message: expect.stringContaining('maxBuffer') } });
    });

    it('reads no origin from a failing command that still prints', async () => {
      const root = repoWithMarker();
      fakeGit('  remote) echo git@example.com:x/y.git; exit 2 ;;');
      expect(await readProject(root)).toEqual({ ok: true, value: { key: root.split('/').pop(), root, hasMarker: true } });
    });

    it('ignores the marker outside git even when ls-files would call it untracked', async () => {
      const root = repoWithMarker();
      fakeGit('  rev-parse) exit 128 ;;\n  ls-files) exit 1 ;;');
      expect(await readProject(root)).toMatchObject({ ok: true, value: { root, hasMarker: false } });
    });

    it('reads an empty answer as none', async () => {
      const root = repoWithMarker();
      fakeGit('  rev-parse) exit 0 ;;');
      expect(await readProject(root)).toMatchObject({ ok: true, value: { root } });
    });
  });
});
