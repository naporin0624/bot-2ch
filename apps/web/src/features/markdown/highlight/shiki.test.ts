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
});
