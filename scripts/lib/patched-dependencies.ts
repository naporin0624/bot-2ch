// Whether the installed packages hold the local patches of patches/. `pnpm install` can leave one out and still exit 0,
// and an install after that finds nothing to do. Local files only: no network, no pnpm, no git.
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

/** `key` is what pnpm takes: a name, a name with a version, or a name with a range. */
export type PatchEntry = { readonly key: string; readonly hash: string; readonly path: string };

/** A package that is linked now, with the hash of its patch. `id` is its key in the lockfile, peers included. */
type LinkedPackage = { readonly id: string; readonly name: string; readonly hash: string };

export type PatchProblem =
  | { readonly kind: 'unlisted'; readonly path: string }
  | { readonly kind: 'unreadable'; readonly path: string }
  | { readonly kind: 'missing'; readonly dependency: string }
  | { readonly kind: 'unpatched'; readonly dependency: string; readonly files: readonly string[] };

type Hunk = { readonly start: number; readonly lines: readonly string[] };
/** What a patched package holds of one file; no hunks means that the patch deletes it. */
type PatchedFile = { readonly file: string; readonly hunks: readonly Hunk[] };

export const REPAIR_COMMAND = 'pnpm install --frozen-lockfile --force';

const LOCKED = / {2}'?(.+?)'?:\n {4}hash: (\S+)\n {4}path: (\S+)/g;
const LINKED = / {2}'?(([^\s(]+)@[^\s(]+\(patch_hash=(\w+)\)\S*?)'?:\s/g;

const textOf = (path: string): string => readFileSync(path, 'utf8').replaceAll('\r\n', '\n');
const namesIn = (folder: string): readonly string[] => (existsSync(folder) ? readdirSync(folder) : []);

/** `patchedDependencies` of pnpm-lock.yaml, which a frozen install holds to pnpm-workspace.yaml. */
export const lockedPatches = (lockfile: string): readonly PatchEntry[] => [...lockfile.matchAll(LOCKED)].map(([, key = '', hash = '', path = '']) => ({ key, hash, path }));

/** From node_modules/.pnpm/lock.yaml, which says what is linked now: an unused folder can stay for days. */
const linkedPackages = (root: string): readonly LinkedPackage[] => {
  const path = join(root, 'node_modules/.pnpm/lock.yaml');
  return existsSync(path)
    ? [...textOf(path).matchAll(LINKED)].map(([, id = '', name = '', hash = '']) => ({
        id,
        name,
        hash,
      }))
    : [];
};

const hunkOf = (text: string): Hunk | undefined => {
  const [head = '', ...body] = text.split('\n');
  const range = /@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/.exec(head);
  const lines = body.filter((line) => /^[ +]/.test(line)).map((line) => line.slice(1));
  return range !== null && lines.length > 0 && lines.length === Number(range[2] ?? 1) ? { start: Number(range[1]), lines } : undefined;
};

const allOf = <T>(items: readonly (T | undefined)[]): readonly T[] | undefined => {
  const found = items.filter((item) => item !== undefined);
  return found.length === items.length && found.length > 0 ? found : undefined;
};

const patchedFileOf = (section: string): PatchedFile | undefined => {
  const [head = '', ...hunks] = section.split(/^(?=@@ )/m);
  const added = /\+\+\+ b\/(.+)/.exec(head)?.[1];
  const deleted = /--- a\/(.+)\n\+\+\+ \/dev\/null/.exec(head)?.[1];
  if (deleted !== undefined) return { file: deleted, hunks: [] };
  const read = allOf(hunks.map(hunkOf));
  return added === undefined || read === undefined ? undefined : { file: added, hunks: read };
};

/** Undefined for a patch with a part this cannot read, so that the part is not passed over. */
export const patchedFilesOf = (patch: string): readonly PatchedFile[] | undefined => allOf(patch.split(/^(?=diff --git )/m).map(patchedFileOf));

const isPatched = (folder: string, { file, hunks }: PatchedFile): boolean => {
  const path = join(folder, file);
  if (hunks.length === 0 || !existsSync(path)) return hunks.length === 0 && !existsSync(path);
  const text = textOf(path).split('\n');
  return hunks.every(({ start, lines }) => lines.every((line, index) => text[start - 1 + index] === line));
};

/** The folder pnpm gives a package: a name that is too long, or has capitals, ends in a hash of the whole name. */
const folderOf = (id: string, longest: number): string => {
  const name = id
    .replaceAll(/[/:]/g, '+')
    .replace(/\)$/, '')
    .replaceAll(/\)\(|[()]/g, '_');
  return name.length > longest || name !== name.toLowerCase() ? `${name.slice(0, longest - 33)}_${createHash('sha256').update(name).digest('hex').slice(0, 32)}` : name;
};

/** pnpm writes down the longest folder name of this install: 120 characters, or 60 on Windows. */
const longestNameOf = (root: string): number => {
  const path = join(root, 'node_modules/.modules.yaml');
  return Number(/virtualStoreDirMaxLength"?: (\d+)/.exec(existsSync(path) ? textOf(path) : '')?.[1] ?? 120);
};

const problemsOf = (root: string, { key, hash, path }: PatchEntry): readonly PatchProblem[] => {
  const patchPath = join(root, path);
  const files = existsSync(patchPath) ? patchedFilesOf(textOf(patchPath)) : undefined;
  if (files === undefined) return [{ kind: 'unreadable', path }];
  const copies = linkedPackages(root)
    .filter((linked) => linked.hash === hash && `${key}@`.startsWith(`${linked.name}@`))
    .map((linked) => join(root, 'node_modules/.pnpm', folderOf(linked.id, longestNameOf(root)), 'node_modules', linked.name));
  if (copies.length === 0 || !copies.every((copy) => existsSync(copy))) return [{ kind: 'missing', dependency: key }];
  const wrong = files.filter((file) => copies.some((copy) => !isPatched(copy, file)));
  return wrong.length === 0 ? [] : [{ kind: 'unpatched', dependency: key, files: wrong.map(({ file }) => file) }];
};

/** `root` holds pnpm-lock.yaml, patches/ and node_modules. */
export const patchProblems = (root: string): readonly PatchProblem[] => {
  const entries = lockedPatches(textOf(join(root, 'pnpm-lock.yaml')));
  const unlisted = namesIn(join(root, 'patches'))
    .map((name) => `patches/${name}`)
    .filter((path) => path.endsWith('.patch') && !entries.some((entry) => entry.path === path));
  return [...unlisted.map((path) => ({ kind: 'unlisted', path }) as const), ...entries.flatMap((entry) => problemsOf(root, entry))];
};

const lineOf = (problem: PatchProblem): string => {
  switch (problem.kind) {
    case 'unlisted':
      return `${problem.path} is not in patchedDependencies of pnpm-lock.yaml. Add it to pnpm-workspace.yaml and run pnpm install, or delete it.`;
    case 'unreadable':
      return `${problem.path} is missing or not a patch this check can read. Make it again with pnpm patch.`;
    case 'missing':
      return `${problem.dependency} is not installed with its patch. Run: ${REPAIR_COMMAND}`;
    case 'unpatched':
      return `${problem.dependency} is installed without its patch (${problem.files.join(', ')}). Run: ${REPAIR_COMMAND}`;
    default: {
      const _exhaustive: never = problem;
      return _exhaustive;
    }
  }
};

/** Undefined when every patch is applied. */
export const patchFailure = (root: string): string | undefined => {
  const problems = patchProblems(root);
  return problems.length === 0 ? undefined : ['Local patches are not applied:', ...problems.map((problem) => `- ${lineOf(problem)}`)].join('\n');
};

/** The Vite plugin that stops a build from an install without a patch. `root` as in patchProblems. */
export const localPatches = (root: string) => ({
  name: 'local-patches',
  apply: 'build' as const,
  configResolved: (): void => {
    const failure = patchFailure(root);
    if (failure !== undefined) throw new Error(failure);
  },
});
