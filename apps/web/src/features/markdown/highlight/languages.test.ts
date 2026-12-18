import { describe, expect, it } from 'vitest';
import { LANGUAGES, languageOf } from './languages';

describe('languageOf', () => {
  it.each([['wgsl'], ['glsl']])('highlights the shader language %s', (language) => {
    expect(languageOf([`language-${language}`])).toBe(language);
  });

  it.each(LANGUAGES.map((language) => [language]))('takes the canonical name %s', (language) => {
    expect(languageOf([`language-${language}`])).toBe(language);
  });

  it.each([
    ['ts', 'typescript'],
    ['mts', 'typescript'],
    ['cts', 'typescript'],
    ['js', 'javascript'],
    ['mjs', 'javascript'],
    ['cjs', 'javascript'],
    ['jsonc', 'json'],
    ['sh', 'shellscript'],
    ['shell', 'shellscript'],
    ['bash', 'shellscript'],
    ['zsh', 'shellscript'],
    ['console', 'shellscript'],
    ['py', 'python'],
    ['golang', 'go'],
    ['rs', 'rust'],
    ['htm', 'html'],
    ['yml', 'yaml'],
    ['md', 'markdown'],
    ['patch', 'diff'],
    ['vert', 'glsl'],
    ['frag', 'glsl'],
  ])('maps the alias %s to %s', (alias, language) => {
    expect(languageOf([`language-${alias}`])).toBe(language);
  });

  it.each([['TS'], ['TypeScript'], ['PY']])('ignores case (%s)', (name) => {
    expect(languageOf([`language-${name}`])).toBeDefined();
  });

  it.each([
    ['an unknown language', ['language-cobol']],
    ['an empty name', ['language-']],
    ['__proto__', ['language-__proto__']],
    ['constructor', ['language-constructor']],
    ['toString', ['language-toString']],
    ['hasOwnProperty', ['language-hasOwnProperty']],
    ['a markup-ish info string', ['language-"><script>alert(1)</script>']],
    ['an attribute-ish info string', ['language-js"onerror=alert(1)']],
    ['a name with a suffix', ['language-jsx2']],
    ['a name with a prefix', ['language-xjs']],
    ['a class without the prefix', ['js']],
    ['no class', []],
  ])('gives nothing for %s', (_name, className) => {
    expect(languageOf(className)).toBeUndefined();
  });

  it('reads the first language-* class', () => {
    expect(languageOf(['other', 'language-py', 'language-go'])).toBe('python');
  });

  it.each([
    ['a string', 'language-js', undefined],
    ['a number', 1, undefined],
    ['undefined', undefined, undefined],
    ['a list with a number', [1, 'language-js'], undefined],
    ['a list of strings', ['language-js'], 'javascript'],
  ])('reads only string lists (%s)', (_name, className, expected) => {
    expect(languageOf(className)).toBe(expected);
  });
});
