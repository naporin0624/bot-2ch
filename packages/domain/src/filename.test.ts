import { describe, expect, it } from 'vitest';
import { FALLBACK_FILENAME, MAX_FILENAME_BYTES, extensionOf, normalizeFilename } from './filename';
import { utf8ByteLength } from './limits';

describe('normalizeFilename (design spec §5)', () => {
  it.each<{ name: string; raw: string; expected: string }>([
    { name: 'keeps a plain name', raw: 'report.pdf', expected: 'report.pdf' },
    { name: 'drops a posix path', raw: '/etc/passwd', expected: 'passwd' },
    { name: 'drops a windows path', raw: 'C:\\Users\\me\\a.txt', expected: 'a.txt' },
    { name: 'drops a traversal', raw: '../../secret.txt', expected: 'secret.txt' },
    { name: 'removes control characters', raw: 'a\u0000b\u001fc\u007fd\u0085e.txt', expected: 'abcde.txt' },
    { name: 'removes zero-width characters', raw: 'a\u200bb\u200cc\u200dd\u200ee\u200ff.txt', expected: 'abcdef.txt' },
    { name: 'removes bidi embedding controls', raw: 'a\u202ab\u202bc\u202cd\u202de\u202ef.txt', expected: 'abcdef.txt' },
    { name: 'removes bidi isolate controls', raw: 'a\u2066b\u2067c\u2068d\u2069e.txt', expected: 'abcde.txt' },
    { name: 'keeps characters next to the removed ranges', raw: 'a\u200ab\u2010c\u2029d\u202fe\u2065f\u206ag.txt', expected: 'a\u200ab\u2010c\u2029d\u202fe\u2065f\u206ag.txt' },
    { name: 'removes leading dots', raw: '...hidden', expected: 'hidden' },
    { name: 'keeps inner dots', raw: 'a.tar.gz', expected: 'a.tar.gz' },
    { name: 'trims surrounding spaces', raw: '  memo.md  ', expected: 'memo.md' },
    { name: 'removes dots after leading spaces', raw: '  .hidden', expected: 'hidden' },
    { name: 'trims spaces after leading dots', raw: '.. secret', expected: 'secret' },
    { name: 'removes dots after a space after a dot', raw: '. .bat', expected: 'bat' },
    { name: 'removes alternating leading dots and spaces', raw: 'x/ . . .hidden.txt', expected: 'hidden.txt' },
    { name: 'mixed separators keep the last segment', raw: 'a\\b/c\\d.txt', expected: 'd.txt' },
    { name: 'a backslash after a slash', raw: 'a/b\\c.txt', expected: 'c.txt' },
    { name: 'removes trailing dots', raw: 'run.bat.', expected: 'run.bat' },
    { name: 'removes trailing dots and spaces', raw: 'a.txt. . ', expected: 'a.txt' },
    { name: 'only dots fall back', raw: '...', expected: FALLBACK_FILENAME },
    { name: 'composes to NFC', raw: 'か\u3099.txt', expected: 'が.txt' },
    { name: 'falls back when nothing is left', raw: '../..', expected: FALLBACK_FILENAME },
    { name: 'falls back for an empty name', raw: '', expected: FALLBACK_FILENAME },
    { name: 'falls back for a trailing separator', raw: 'dir/', expected: FALLBACK_FILENAME },
  ])('$name', ({ raw, expected }) => {
    expect(normalizeFilename(raw)).toBe(expected);
  });

  it('fallback is "file"', () => {
    expect(FALLBACK_FILENAME).toBe('file');
    expect(MAX_FILENAME_BYTES).toBe(255);
  });

  it('keeps a name of exactly 255 bytes', () => {
    const raw = `${'a'.repeat(251)}.txt`;
    expect(normalizeFilename(raw)).toBe(raw);
  });

  it('cuts a long name to 255 bytes and keeps the extension', () => {
    expect(normalizeFilename(`${'a'.repeat(300)}.txt`)).toBe(`${'a'.repeat(251)}.txt`);
  });

  it('never splits a multi-byte character', () => {
    const result = normalizeFilename(`${'あ'.repeat(100)}.txt`);
    expect(result).toBe(`${'あ'.repeat(83)}.txt`);
    expect(utf8ByteLength(result)).toBe(253);
  });

  it('stops at the first character that does not fit', () => {
    expect(normalizeFilename(`${'a'.repeat(254)}あb`)).toBe('a'.repeat(254));
  });

  it('cuts a long name without an extension', () => {
    expect(normalizeFilename('b'.repeat(300))).toBe('b'.repeat(255));
  });

  it('treats a very long "extension" as part of the name', () => {
    const raw = `x.${'e'.repeat(300)}`;
    expect(normalizeFilename(raw)).toBe(raw.slice(0, 255));
  });

  it('keeps an extension of 16 bytes', () => {
    const ext = `.${'e'.repeat(15)}`;
    expect(normalizeFilename(`${'a'.repeat(300)}${ext}`)).toBe(`${'a'.repeat(255 - 16)}${ext}`);
  });

  it.each<{ name: string; raw: string }>([
    { name: 'a trailing dot', raw: `${'A'.repeat(250)}.bat.${'z'.repeat(20)}` },
    { name: 'a trailing space', raw: `${'A'.repeat(250)}.bat ${'z'.repeat(20)}` },
    { name: 'trailing dots and spaces', raw: `${'A'.repeat(248)}.bat. . ${'z'.repeat(20)}` },
  ])('does not end with $name after the cut', ({ raw }) => {
    expect(normalizeFilename(raw)).toBe(`${raw.slice(0, raw.indexOf('.bat'))}.bat`);
  });

  it('cuts a 17-byte extension with the name', () => {
    const raw = `${'a'.repeat(300)}.${'e'.repeat(16)}`;
    expect(normalizeFilename(raw)).toBe('a'.repeat(255));
  });
});

describe('extensionOf', () => {
  it.each<{ name: string; expected: string | undefined }>([
    { name: 'a.PNG', expected: 'png' },
    { name: 'a.tar.gz', expected: 'gz' },
    { name: 'README', expected: undefined },
    { name: 'trailing.', expected: undefined },
    { name: '.env', expected: undefined },
    { name: 'x.y', expected: 'y' },
  ])('$name → $expected', ({ name, expected }) => {
    expect(extensionOf(name)).toBe(expected);
  });
});
