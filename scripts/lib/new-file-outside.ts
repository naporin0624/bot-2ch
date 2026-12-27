import { existsSync, realpathSync } from 'node:fs';
import { basename, dirname, join, resolve, sep } from 'node:path';

const isInside = (folder: string, root: string): boolean => `${folder}${sep}`.startsWith(`${root}${sep}`);

/** The real path of a file to create, or undefined when its folder is missing or, links followed, in one of the roots. */
export const newFileOutside = (file: string, roots: readonly string[]): string | undefined => {
  const parent = dirname(resolve(file));
  if (!existsSync(parent)) return undefined;
  const folder = realpathSync.native(parent);
  return roots.filter((root) => existsSync(root)).some((root) => isInside(folder, realpathSync.native(root))) ? undefined : join(folder, basename(file));
};
