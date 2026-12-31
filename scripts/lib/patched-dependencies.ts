// Whether the installed packages hold the local patches of patches/. `pnpm install` can leave one out and still exit 0,
// and an install after that finds nothing to do. Local files only: no network, no pnpm, no git.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export type PatchEntry = { readonly name: string; readonly version: string; readonly hash: string; readonly path: string };

export type PatchProblem =
  | { readonly kind: 'unlisted'; readonly path: string }
  | { readonly kind: 'unreadable'; readonly path: string }
  | { readonly kind: 'missing'; readonly dependency: string }
  | { readonly kind: 'unpatched'; readonly dependency: string; readonly files: readonly string[] };

type Hunk = { readonly start: number; readonly lines: readonly string[] };
/** What a patched package holds of one file; no hunks means that the patch deletes it. */
type PatchedFile = { readonly file: string; readonly hunks: readonly Hunk[] };

export const REPAIR_COMMAND = 'pnpm install --frozen-lockfile --force';

const LOCKED = /^ {2}'?(.+)@(\d[^':]*)'?:\n {4}hash: (\S+)\n {4}path: (\S+)$/gm;

/** `patchedDependencies` of pnpm-lock.yaml, which a frozen install holds to pnpm-workspace.yaml. */
export const lockedPatches = (lockfile: string): readonly PatchEntry[] => {
  const section = /^patchedDependencies:\n((?: .*\n)+)/m.exec(lockfile)?.[1] ?? '';
  return [...section.matchAll(LOCKED)].map(([, name = '', version = '', hash = '', path = '']) => ({ name, version, hash, path }));
};

const hunkOf = (text: string): Hunk | undefined => {
  const [head = '', ...body] = text.split('\n');
  const [, start, count = '1'] = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/.exec(head) ?? [];
  const lines = body.filter((line) => /^[ +]/.test(line)).map((line) => line.slice(1));
  return start !== undefined && lines.length === Number(count) ? { start: Number(start), lines } : undefined;
};

const allOf = <T>(items: readonly (T | undefined)[]): readonly T[] | undefined => {
  const found = items.filter((item) => item !== undefined);
  return found.length === items.length && found.length > 0 ? found : undefined;
};

const patchedFileOf = (section: string): PatchedFile | undefined => {
  const [head = '', ...hunks] = section.split(/^(?=@@ )/m);
  const added = /^\+\+\+ b\/(.+)$/m.exec(head)?.[1];
  const deleted = /^--- a\/(.+)\n\+\+\+ \/dev\/null$/m.exec(head)?.[1];
  if (deleted !== undefined) return { file: deleted, hunks: [] };
  const read = allOf(hunks.map(hunkOf));
  return added === undefined || read === undefined ? undefined : { file: added, hunks: read };
};

/** Undefined for a patch with a part this cannot read, so that the part is not passed over. */
export const patchedFilesOf = (patch: string): readonly PatchedFile[] | undefined => allOf(patch.split(/^(?=diff --git )/m).map(patchedFileOf));

const isPatched = (folder: string, { file, hunks }: PatchedFile): boolean => {
  const path = join(folder, file);
  if (hunks.length === 0 || !existsSync(path)) return hunks.length === 0 && !existsSync(path);
  const text = readFileSync(path, 'utf8').split('\n');
  return hunks.every(({ start, lines }) => lines.every((line, index) => text[start - 1 + index] === line));
};

/** pnpm cuts a longer folder name (60 characters on Windows, else 120) and ends it with 33 of its own. */
const folderStart = ({ name, version, hash }: PatchEntry, platform: string): string => `${name.replace('/', '+')}@${version}_patch_hash=${hash}`.slice(0, platform === 'win32' ? 27 : 87);

const problemsOf = (root: string, installed: readonly string[], entry: PatchEntry, platform: string): readonly PatchProblem[] => {
  const dependency = `${entry.name}@${entry.version}`;
  const patchPath = join(root, entry.path);
  const files = existsSync(patchPath) ? patchedFilesOf(readFileSync(patchPath, 'utf8')) : undefined;
  if (files === undefined) return [{ kind: 'unreadable', path: entry.path }];
  // One folder per set of peers; a folder of an older hash is a leftover that nothing links to.
  const copies = installed.filter((folder) => folder.startsWith(folderStart(entry, platform)));
  if (copies.length === 0) return [{ kind: 'missing', dependency }];
  const wrong = files.filter((file) => copies.some((copy) => !isPatched(join(root, 'node_modules/.pnpm', copy, 'node_modules', entry.name), file)));
  return wrong.length === 0 ? [] : [{ kind: 'unpatched', dependency, files: wrong.map(({ file }) => file) }];
};

const namesIn = (folder: string): readonly string[] => (existsSync(folder) ? readdirSync(folder) : []);

/** `root` holds pnpm-lock.yaml, patches/ and node_modules. */
export const patchProblems = (root: string, platform: string = process.platform): readonly PatchProblem[] => {
  const entries = lockedPatches(readFileSync(join(root, 'pnpm-lock.yaml'), 'utf8'));
  const installed = namesIn(join(root, 'node_modules/.pnpm'));
  const unlisted = namesIn(join(root, 'patches'))
    .map((name) => `patches/${name}`)
    .filter((path) => path.endsWith('.patch') && !entries.some((entry) => entry.path === path));
  return [...unlisted.map((path) => ({ kind: 'unlisted', path }) as const), ...entries.flatMap((entry) => problemsOf(root, installed, entry, platform))];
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
export const patchFailure = (root: string, platform?: string): string | undefined => {
  const problems = patchProblems(root, platform);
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
