import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { LANGUAGES } from './languages';
import { ENGINE_OPTIONS, createPostShiki } from './shiki';

describe('createPostShiki', () => {
  const shiki = createPostShiki();

  it('loads every allowlisted language', () => {
    expect(shiki.getLoadedLanguages()).toEqual(expect.arrayContaining([...LANGUAGES]));
  });

  it('pins the regex target (the same patterns in workerd and in every browser)', () => {
    expect(ENGINE_OPTIONS).toEqual({ target: 'ES2018' });
  });

  it('loads the two GitHub themes only', () => {
    expect(shiki.getLoadedThemes().toSorted()).toEqual(['github-dark', 'github-light']);
  });

  // The highlighter relies on the merged tokenizer's caps and its fallback hook, which are not semver-stable API.
  it('pins every Shiki package to an exact version', () => {
    const manifest = JSON.parse(readFileSync(new URL('../../../../package.json', import.meta.url), 'utf8')) as Record<string, Record<string, string> | undefined>;
    const shikiVersions = Object.entries({ ...manifest['dependencies'], ...manifest['devDependencies'] }).filter(([name]) => name.startsWith('@shikijs/'));
    expect(shikiVersions.map(([name]) => name).toSorted()).toEqual(['@shikijs/core', '@shikijs/engine-javascript', '@shikijs/langs', '@shikijs/themes', '@shikijs/types']);
    expect(shikiVersions.filter(([, version]) => !/^\d+\.\d+\.\d+$/.test(version))).toEqual([]);
  });
});
