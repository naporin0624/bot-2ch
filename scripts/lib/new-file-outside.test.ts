import { mkdirSync, mkdtempSync, realpathSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { newFileOutside } from './new-file-outside';

const makeFolders = () => {
  const base = realpathSync.native(mkdtempSync(join(tmpdir(), 'new-file-outside-')));
  const [root, other, notes] = ['repo', 'elsewhere/worktree', 'notes'].map((name) => join(base, name));
  for (const folder of [join(base, 'repo/deep'), join(base, 'elsewhere/worktree'), join(base, 'notes')]) mkdirSync(folder, { recursive: true });
  symlinkSync(join(base, 'repo'), join(base, 'link'));
  return { base, root: root ?? '', other: other ?? '', notes: notes ?? '' };
};

describe('newFileOutside', () => {
  const { base, root, other, notes } = makeFolders();
  const roots = [root, other];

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
  ])('refuses a file %s', (_, path) => {
    expect(newFileOutside(`${base}/${path}`, roots)).toBeUndefined();
  });

  it('refuses a folder that is not there', () => {
    expect(newFileOutside(join(base, 'missing/x'), roots)).toBeUndefined();
  });

  it('leaves out a root that is gone', () => {
    expect(newFileOutside(join(notes, 'x'), [...roots, join(base, 'gone')])).toBe(join(notes, 'x'));
  });
});
