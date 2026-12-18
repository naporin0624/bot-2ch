// @vitest-environment node
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

const UI_SRC = dirname(fileURLToPath(import.meta.url));
const UI_ROOT = resolve(UI_SRC, '..');
const NON_COMPONENT_EXPORTS = ['./preset', './package.json', './panda.buildinfo.json'];

const readExports = (): ReadonlyMap<string, unknown> => {
  const pkg: unknown = JSON.parse(readFileSync(join(UI_ROOT, 'package.json'), 'utf8'));
  if (typeof pkg !== 'object' || pkg === null || !('exports' in pkg)) return new Map();
  const { exports } = pkg;
  return new Map(typeof exports === 'object' && exports !== null ? Object.entries(exports) : []);
};

const componentKeys = (): readonly string[] =>
  readdirSync(UI_SRC, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && existsSync(join(UI_SRC, entry.name, 'index.tsx')))
    .map((entry) => `./${entry.name}`);

it('exports every component from dist', () => {
  const exports = readExports();
  for (const key of componentKeys()) {
    expect({ key, target: exports.get(key) }).toEqual({ key, target: expect.stringMatching(/^\.\/dist\//) });
  }
});

it('exports nothing that has no component or entry behind it', () => {
  const expected = new Set([...componentKeys(), ...NON_COMPONENT_EXPORTS]);
  expect([...readExports().keys()].filter((key) => !expected.has(key))).toEqual([]);
});

it('exports the preset and the buildinfo', () => {
  const exports = readExports();
  expect(exports.get('./preset')).toEqual(expect.stringMatching(/^\.\/dist\//));
  expect(exports.get('./panda.buildinfo.json')).toBe('./dist/panda.buildinfo.json');
});

it('points every export at a file that exists (run `pnpm -F @bot-2ch/ui build` first)', () => {
  const missing = [...readExports().values()].filter((target) => typeof target !== 'string' || !existsSync(join(UI_ROOT, target)));
  expect(missing).toEqual([]);
});
