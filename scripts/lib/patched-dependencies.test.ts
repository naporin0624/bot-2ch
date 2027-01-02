import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { REPAIR_COMMAND, localPatches, lockedPatches, patchFailure, patchProblems, patchedFilesOf } from './patched-dependencies';

const HASH = 'a'.repeat(64);
const PATCH = `diff --git a/lib/index.js b/lib/index.js
index 1111111..2222222 100644
--- a/lib/index.js
+++ b/lib/index.js
@@ -1,3 +1,4 @@
 one
-two
+TWO
+2.5
 three
@@ -8 +9 @@ function later() {
-eight
+EIGHT
`;
const PATCHED = 'one\nTWO\n2.5\nthree\nfour\nfive\nsix\nseven\nEIGHT\n';
const PUBLISHED = 'one\ntwo\nthree\nfour\nfive\nsix\nseven\neight\n';

let root = '';

const write = (path: string, text: string): void => {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), text);
};
const lock = (...entries: readonly (readonly [string, string, string?])[]): void =>
  write(
    'pnpm-lock.yaml',
    `lockfileVersion: '9.0'\n\npatchedDependencies:\n${entries.map(([key, path, hash = HASH]) => `  ${key}:\n    hash: ${hash}\n    path: ${path}\n`).join('')}\nimporters:\n  .: {}\n`,
  );
const folderOf = (key: string, hash = HASH): string => `node_modules/.pnpm/${key.replace('/', '+')}_patch_hash=${hash}`;
const install = (text: string, folder = folderOf('a@1.0.0'), name = 'a'): void => write(`${folder}/node_modules/${name}/lib/index.js`, text);
/** What pnpm says it links now: node_modules/.pnpm/lock.yaml. */
const link = (...keys: readonly string[]): void =>
  write(
    'node_modules/.pnpm/lock.yaml',
    `importers:\n  .: {}\n\nsnapshots:\n${keys.map((key, index) => `\n  ${key}:${index === 0 ? ' {}' : `\n    dependencies:\n      c: 1.0.0(patch_hash=${HASH})`}\n`).join('')}`,
  );
const hashOf = (text: string): string => createHash('sha256').update(text).digest('hex').slice(0, 32);
const linked = (id: string, hash = HASH): string => `${id}(patch_hash=${hash})`;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'patched-dependencies-'));
  lock(['a@1.0.0', 'patches/a.patch']);
  write('patches/a.patch', PATCH);
  link(linked('a@1.0.0'));
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe('patchProblems', () => {
  const unpatched = { kind: 'unpatched', dependency: 'a@1.0.0', files: ['lib/index.js'] };

  it('finds nothing when the package holds its patch', () => {
    install(PATCHED);
    expect(patchProblems(root)).toEqual([]);
  });

  it.each([
    ['as it was published', PUBLISHED],
    ['with only the first change', PATCHED.replace('EIGHT', 'eight')],
    ['with only the last change', PATCHED.replace('TWO', 'two')],
    ['with a line of the patch missing', PATCHED.replace('2.5\n', '')],
    ['cut before the last change', 'one\nTWO\n2.5\nthree\n'],
  ])('finds a package %s, in a folder named for its patch', (_, text) => {
    install(text);
    expect(patchProblems(root)).toEqual([unpatched]);
  });

  it('finds a package without the file', () => {
    write(`${folderOf('a@1.0.0')}/node_modules/a/package.json`, '{}');
    expect(patchProblems(root)).toEqual([unpatched]);
  });

  it.each(['a', 'a@1', 'a@^1.0.0', "'a@1.0.0 || 9.0.0'"])('takes %s as the key of a patch', (key) => {
    lock([key, 'patches/a.patch']);
    install(PATCHED);
    expect(patchProblems(root)).toEqual([]);
    install(PUBLISHED);
    expect(patchProblems(root)).toEqual([{ ...unpatched, dependency: key.replaceAll("'", '') }]);
  });

  it.each(['pnpm-lock.yaml', 'patches/a.patch', `${folderOf('a@1.0.0')}/node_modules/a/lib/index.js`, 'node_modules/.pnpm/lock.yaml'])('reads %s with Windows line ends', (path) => {
    install(PATCHED);
    write(path, readFileSync(join(root, path), 'utf8').replaceAll('\n', '\r\n'));
    expect(patchProblems(root)).toEqual([]);
  });

  it('holds each version of a package to its own patch', () => {
    const other = 'e'.repeat(64);
    lock(['a@1.0.0', 'patches/a.patch'], ['a@2.0.0', 'patches/a2.patch', other]);
    write('patches/a2.patch', PATCH.replace('+TWO', '+DEUX'));
    link(linked('a@1.0.0'), linked('a@2.0.0', other));
    install(PATCHED);
    install(PATCHED.replace('TWO', 'DEUX'), folderOf('a@2.0.0', other));
    expect(patchProblems(root)).toEqual([]);
  });

  it('looks at every copy of the package, one per set of peers', () => {
    install(PATCHED);
    install(PUBLISHED, `${folderOf('a@1.0.0')}_b@2_@s+d@3__e@4_f@5_`);
    link(linked('a@1.0.0'), `${linked('a@1.0.0')}(b@2(@s/d@3))(e@4(f@5))`);
    expect(patchProblems(root)).toEqual([unpatched]);
  });

  it('leaves out what an older install left behind', () => {
    install(PATCHED);
    install(PUBLISHED, 'node_modules/.pnpm/a@1.0.0');
    install(PUBLISHED, folderOf('a@1.0.0', 'b'.repeat(64)));
    expect(patchProblems(root)).toEqual([]);
  });

  it.each([
    ['not installed at all', () => rmSync(join(root, 'node_modules'), { recursive: true })],
    ['linked, but its folder is gone', () => undefined],
    [
      'linked twice, but one of the folders is gone',
      () => {
        install(PATCHED);
        link(linked('a@1.0.0'), `${linked('a@1.0.0')}(b@2.0.0)`);
      },
    ],
    [
      'linked without a patch, and the patched copy is a leftover',
      () => {
        install(PATCHED);
        install(PUBLISHED, 'node_modules/.pnpm/a@1.0.0');
        link('a@1.0.0', `d@1.0.0(${linked('b@2.0.0')})`);
      },
    ],
    [
      'linked with an older patch',
      () => {
        install(PATCHED);
        link(linked('a@1.0.0', 'b'.repeat(64)));
      },
    ],
  ])('says that a package is missing when it is %s', (_, arrange) => {
    arrange();
    expect(patchProblems(root)).toEqual([{ kind: 'missing', dependency: 'a@1.0.0' }]);
  });

  it('covers a patch as soon as it is there', () => {
    install(PATCHED);
    write('patches/later.patch', PATCH);
    write('patches/README.md', 'notes');
    expect(patchProblems(root)).toEqual([{ kind: 'unlisted', path: 'patches/later.patch' }]);
    lock(['a@1.0.0', 'patches/a.patch'], ["'@s/later@2.0.0-rc.1'", 'patches/later.patch']);
    link(linked('a@1.0.0'), `'${linked('@s/later@2.0.0-rc.1')}'`);
    install(PUBLISHED, folderOf('@s/later@2.0.0-rc.1'), '@s/later');
    expect(patchProblems(root)).toEqual([{ ...unpatched, dependency: '@s/later@2.0.0-rc.1' }]);
    install(PATCHED, folderOf('@s/later@2.0.0-rc.1'), '@s/later');
    expect(patchProblems(root)).toEqual([]);
  });

  it.each([
    ['the longest name, 120 characters by default', `a-package@1.0.0-${'x'.repeat(28)}`, undefined, (full: string) => full],
    ['a longer name', `a-package@1.0.0-${'x'.repeat(29)}`, undefined, (full: string) => `${full.slice(0, 87)}_${hashOf(full)}`],
    ['a name too long for Windows', 'a-package-with-quite-a-long-name@1.0.0', 'virtualStoreDirMaxLength: 60', (full: string) => `${full.slice(0, 27)}_${hashOf(full)}`],
    [
      'a name too long for Windows, as a newer pnpm writes the limit',
      'a-package-with-quite-a-long-name@1.0.0',
      '"virtualStoreDirMaxLength": 60,',
      (full: string) => `${full.slice(0, 27)}_${hashOf(full)}`,
    ],
    ['a name with capitals', 'JSONStream@1.3.5', undefined, (full: string) => `${full.slice(0, 87)}_${hashOf(full)}`],
    ['a file as the version', 'a@file:lib/a.tgz', undefined, () => `a@file+lib+a.tgz_patch_hash=${HASH}`],
  ])('finds the folder of %s, and no leftover beside it', (_, id, longest, folder) => {
    const name = id.slice(0, id.indexOf('@'));
    const full = `${id}_patch_hash=${HASH}`;
    lock([name, 'patches/a.patch']);
    link(linked(id));
    if (longest !== undefined) write('node_modules/.modules.yaml', `layoutVersion: 5\n${longest}\n`);
    install(PUBLISHED, `node_modules/.pnpm/${id.replaceAll(/[/:]/g, '+')}`, name);
    install(PUBLISHED, `node_modules/.pnpm/${full.slice(0, 27)}_${'0'.repeat(32)}`, name);
    install(PATCHED, `node_modules/.pnpm/${folder(full)}`, name);
    expect(patchProblems(root)).toEqual([]);
    install(PUBLISHED, `node_modules/.pnpm/${folder(full)}`, name);
    expect(patchProblems(root)).toEqual([{ ...unpatched, dependency: name }]);
  });

  it.each([
    ['is not there', () => rmSync(join(root, 'patches'), { recursive: true })],
    ['is not a patch', () => write('patches/a.patch', 'hello\n')],
  ])('says so when the patch file %s', (_, arrange) => {
    install(PATCHED);
    arrange();
    expect(patchProblems(root)).toEqual([{ kind: 'unreadable', path: 'patches/a.patch' }]);
  });

  it('checks a file that the patch deletes, and one that it adds', () => {
    write(
      'patches/a.patch',
      'diff --git a/old.js b/old.js\ndeleted file mode 100644\n--- a/old.js\n+++ /dev/null\n@@ -1 +0,0 @@\n-old\ndiff --git a/new.js b/new.js\nnew file mode 100644\n--- /dev/null\n+++ b/new.js\n@@ -0,0 +1 @@\n+new\n',
    );
    const at = (file: string): string => `${folderOf('a@1.0.0')}/node_modules/a/${file}`;
    write(at('old.js'), 'old\n');
    expect(patchProblems(root)).toEqual([{ ...unpatched, files: ['old.js', 'new.js'] }]);
    expect(patchFailure(root)).toContain('(old.js, new.js)');
    rmSync(join(root, at('old.js')));
    write(at('new.js'), 'new\n');
    expect(patchProblems(root)).toEqual([]);
  });

  it('has nothing to check in a repository without patches', () => {
    write('pnpm-lock.yaml', "lockfileVersion: '9.0'\n");
    rmSync(join(root, 'patches'), { recursive: true });
    expect(patchProblems(root)).toEqual([]);
  });
});

describe('patchedFilesOf', () => {
  it('reads the lines after the change, and where they start', () => {
    expect(patchedFilesOf(PATCH)).toEqual([
      {
        file: 'lib/index.js',
        hunks: [
          { start: 1, lines: ['one', 'TWO', '2.5', 'three'] },
          { start: 9, lines: ['EIGHT'] },
        ],
      },
    ]);
  });

  it('keeps a line that quotes the head of a diff', () => {
    const quoting = PATCH.replace('+2.5', '+see diff --git a/x b/x');
    expect(patchedFilesOf(quoting)?.map(({ hunks }) => hunks[0]?.lines[2])).toEqual(['see diff --git a/x b/x']);
  });

  it.each([
    ['a hunk with fewer lines than it says', PATCH.replace('+2.5\n', '')],
    ['a hunk that leaves nothing to look for', PATCH.replace('@@ -8 +9 @@', '@@ -8 +8,0 @@').replace('+EIGHT\n', '')],
    ['a hunk without numbers', PATCH.replace('@@ -8 +9 @@', '@@ later @@')],
    ['a file without a name', PATCH.replace('+++ b/lib/index.js\n', '')],
    ['a file without hunks, such as a binary one', `${PATCH}diff --git a/x.png b/x.png\nBinary files a/x.png and b/x.png differ\n`],
    ['a file whose hunks are cut off', '--- a/x.js\n+++ b/x.js\n'],
    ['an empty file', ''],
  ])('refuses %s', (_, patch) => {
    expect(patchedFilesOf(patch)).toBeUndefined();
  });
});

describe('patchFailure', () => {
  it('is undefined when every patch is applied', () => {
    install(PATCHED);
    expect(patchFailure(root)).toBeUndefined();
  });

  it('names the package and the command that repairs it', () => {
    install(PUBLISHED);
    expect(patchFailure(root)).toBe(`Local patches are not applied:\n- a@1.0.0 is installed without its patch (lib/index.js). Run: pnpm install --frozen-lockfile --force`);
  });

  it('says what to do about each other problem', () => {
    lock(['a@1.0.0', 'patches/a.patch'], ['b@1.0.0', 'patches/b.patch']);
    write('patches/c.patch', PATCH);
    rmSync(join(root, 'node_modules'), { recursive: true });
    expect(patchFailure(root)?.split('\n')).toEqual([
      'Local patches are not applied:',
      '- patches/c.patch is not in patchedDependencies of pnpm-lock.yaml. Add it to pnpm-workspace.yaml and run pnpm install, or delete it.',
      `- a@1.0.0 is not installed with its patch. Run: ${REPAIR_COMMAND}`,
      '- patches/b.patch is missing or not a patch this check can read. Make it again with pnpm patch.',
    ]);
  });
});

describe('localPatches: the Vite plugin', () => {
  it('stops a build from an install without a patch, and only a build', () => {
    install(PUBLISHED);
    const plugin = localPatches(root);
    expect(plugin).toMatchObject({ name: 'local-patches', apply: 'build' });
    expect(() => plugin.configResolved()).toThrow(REPAIR_COMMAND);
  });

  it('lets a build go on when every patch is applied', () => {
    install(PATCHED);
    expect(() => localPatches(root).configResolved()).not.toThrow();
  });
});

describe('the patches of this repository', () => {
  const here = join(import.meta.dirname, '../..');

  it('are all in the lockfile, and all readable', () => {
    const entries = lockedPatches(readFileSync(join(here, 'pnpm-lock.yaml'), 'utf8'));
    expect(entries.length).toBeGreaterThan(0);
    for (const { path } of entries) expect(patchedFilesOf(readFileSync(join(here, path), 'utf8'))).toBeDefined();
  });
});
