// @vitest-environment node
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const UI_SRC = dirname(fileURLToPath(import.meta.url));
const UI_ROOT = resolve(UI_SRC, '..');

const readJson = (path: string): unknown => JSON.parse(readFileSync(path, 'utf8'));

const keysAt = (value: unknown, path: readonly string[]): readonly string[] => {
  const [key, ...rest] = path;
  if (typeof value !== 'object' || value === null) return [];
  if (key === undefined) return Object.keys(value);
  return keysAt(Object.entries(value).find(([name]) => name === key)?.[1], rest);
};

const manifest = readJson(join(UI_ROOT, 'package.json'));
const RUNTIME_PACKAGES = new Set([...keysAt(manifest, ['dependencies']), ...keysAt(manifest, ['peerDependencies'])]);
const TEST_PACKAGES = new Set(keysAt(manifest, ['devDependencies']).filter((name) => /vitest|testing-library/.test(name)));
const SUBPATH_IMPORTS = new Set(keysAt(manifest, ['imports']));

const listSources = (dir: string): readonly string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return listSources(path);
    return /\.tsx?$/.test(entry.name) ? [path] : [];
  });

const isTestFile = (path: string): boolean => /\.test\.tsx?$/.test(path);

const specifiersOf = (source: string): readonly string[] =>
  [...source.matchAll(/(?:from\s+|import\s+|import\s*\(\s*)['"]([^'"]+)['"]/g)].flatMap((match) => (match[1] === undefined ? [] : [match[1]]));

const packageNameOf = (specifier: string): string =>
  specifier
    .split('/')
    .slice(0, specifier.startsWith('@') ? 2 : 1)
    .join('/');

const escapesPackage = (specifier: string, importer: string): boolean => specifier.startsWith('.') && relative(UI_ROOT, resolve(dirname(importer), specifier)).startsWith('..');

const isUndeclared = (specifier: string, importer: string): boolean => {
  if (specifier.startsWith('.') || specifier.startsWith('node:') || SUBPATH_IMPORTS.has(specifier)) return false;
  const name = packageNameOf(specifier);
  return !RUNTIME_PACKAGES.has(name) && !(isTestFile(importer) && TEST_PACKAGES.has(name));
};

const offendersOf = (sources: ReadonlyMap<string, string>): readonly string[] =>
  [...sources].flatMap(([path, source]) =>
    specifiersOf(source)
      .filter((specifier) => escapesPackage(specifier, path) || isUndeclared(specifier, path))
      .map((specifier) => `${relative(UI_ROOT, path)}: ${specifier}`),
  );

describe('@bot-2ch/ui import boundary', () => {
  const component = join(UI_SRC, 'a', 'index.tsx');
  const componentTest = join(UI_SRC, 'a', 'a.test.tsx');
  const quoted = (specifier: string): string => `'${specifier}'`;
  const check = (path: string, specifier: string): readonly string[] => offendersOf(new Map([[path, `import x from ${quoted(specifier)};`]]));

  // App path aliases (`~/`, `@/`) and sibling workspace packages are not declared, so they count as undeclared.
  it('rejects an app alias and an undeclared workspace package', () => {
    expect(check(component, '~/routes/index')).toHaveLength(1);
    expect(check(component, '@/components/x')).toHaveLength(1);
    expect(check(component, '@bot-2ch/server')).toHaveLength(1);
  });

  it('rejects a relative path that leaves the package', () => {
    expect(check(component, '../../../apps/web/src/x')).toHaveLength(1);
    expect(check(component, '../preset')).toEqual([]);
  });

  it('rejects a package the ui does not declare', () => {
    expect(check(component, 'jotai')).toEqual(['src/a/index.tsx: jotai']);
    expect(check(component, 'jotai/utils')).toHaveLength(1);
  });

  it('accepts declared packages, node builtins and the styled-system import', () => {
    for (const specifier of ['react', 'react-aria-components', '#styled/css', 'node:fs']) {
      expect({ specifier, offenders: check(component, specifier) }).toEqual({ specifier, offenders: [] });
    }
  });

  it('lets only test files use the test runner packages', () => {
    expect(check(componentTest, 'vitest')).toEqual([]);
    expect(check(componentTest, '@testing-library/react')).toEqual([]);
    expect(check(component, 'vitest')).toHaveLength(1);
  });

  it('imports no app code and no undeclared package', () => {
    const sources = new Map(listSources(UI_SRC).map((path) => [path, readFileSync(path, 'utf8')]));
    expect(offendersOf(sources)).toEqual([]);
  });
});
