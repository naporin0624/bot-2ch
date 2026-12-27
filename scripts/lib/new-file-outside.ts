import { existsSync, realpathSync, statSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';

/** Paths cannot tell it: macOS shows a folder under `/System/Volumes/Data` too. The inode there is past what a number holds. */
const identityOf = (folder: string): string => {
  const { dev, ino } = statSync(folder, { bigint: true });
  return `${dev}:${ino}`;
};

const withParents = (folder: string): readonly string[] => {
  const parent = dirname(folder);
  return parent === folder ? [folder] : [folder, ...withParents(parent)];
};

/** A clone has a folder `.git`, a linked worktree and a submodule a file. */
const isWorkTree = (folder: string): boolean => existsSync(join(folder, '.git'));

/** The real path of a file to create, or undefined when its folder is missing or, links followed, in one of the roots or any git work tree. */
export const newFileOutside = (file: string, roots: readonly string[]): string | undefined => {
  const parent = dirname(resolve(file));
  if (!existsSync(parent)) return undefined;
  const folder = realpathSync.native(parent);
  const refused = new Set(roots.filter((root) => existsSync(root)).map(identityOf));
  return withParents(folder).some((above) => isWorkTree(above) || refused.has(identityOf(above))) ? undefined : join(folder, basename(file));
};
