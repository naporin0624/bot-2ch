import { existsSync, mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { newFileOutside } from './new-file-outside';

const makeFolders = () => {
  const base = realpathSync.native(mkdtempSync(join(tmpdir(), 'new-file-outside-')));
  for (const folder of ['repo/deep', 'elsewhere/worktree', 'notes', 'clone/.git/info', 'clone/deep/er', 'linked/deep']) mkdirSync(join(base, folder), { recursive: true });
  // A linked worktree and a submodule have a file there.
  writeFileSync(join(base, 'linked/.git'), 'gitdir: /somewhere\n');
  symlinkSync(join(base, 'repo'), join(base, 'link'));
  return base;
};

/** macOS shows the same folders under this path too, and no path function tells that they are the same. */
const FIRMLINK = '/System/Volumes/Data';

describe('newFileOutside', () => {
  const base = makeFolders();
  const notes = join(base, 'notes');
  const roots = [join(base, 'repo'), join(base, 'elsewhere/worktree')];

  it('gives the path of a file outside every root', () => {
    expect(newFileOutside(join(notes, 'x.jsonl'), roots)).toBe(join(notes, 'x.jsonl'));
    expect(newFileOutside(join(base, 'x.jsonl'), roots)).toBe(join(base, 'x.jsonl'));
  });

  it('takes a folder that only starts like a root', () => {
    mkdirSync(join(base, 'repo-notes'));
    expect(newFileOutside(join(base, 'repo-notes/x'), roots)).toBe(join(base, 'repo-notes/x'));
  });

  it.each([
    ['in a root', 'repo/x'],
    ['below a root', 'repo/deep/x'],
    ['in another root', 'elsewhere/worktree/x'],
    ['with a name that starts with dots', 'repo/..x'],
    ['through a link', 'link/x'],
    ['through a link and back up', 'link/deep/../x'],
    ['in another clone', 'clone/x'],
    ['deep in another clone', 'clone/deep/er/x'],
    ['in the git folder of a clone', 'clone/.git/info/x'],
    ['in a worktree that is not in the list', 'linked/deep/x'],
  ])('refuses a file %s', (_, path) => {
    expect(newFileOutside(`${base}/${path}`, roots)).toBeUndefined();
  });

  it.runIf(existsSync(`${FIRMLINK}${base}`)).each(['repo/x', 'repo/deep/x', 'clone/deep/x'])('refuses %s through a firmlink', (path) => {
    expect(newFileOutside(`${FIRMLINK}${base}/${path}`, roots)).toBeUndefined();
  });

  it('looks as far up as the top folder', () => {
    expect(newFileOutside(join(notes, 'x'), ['/'])).toBeUndefined();
  });

  it('refuses a folder that is not there, or is a file', () => {
    writeFileSync(join(notes, 'file'), '');
    expect(newFileOutside(join(notes, 'file/x'), roots)).toBeUndefined();
    expect(newFileOutside(join(base, 'missing/x'), roots)).toBeUndefined();
  });

  it('leaves out a root that is gone', () => {
    expect(newFileOutside(join(notes, 'x'), [...roots, join(base, 'gone')])).toBe(join(notes, 'x'));
  });
});
