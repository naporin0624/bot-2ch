import { describe, expect, it } from 'vitest';
import { fileKindLabel, formatBytes, formatPostedAt, isoOf } from './format';

describe('formatBytes', () => {
  it.each([
    [0, '0 B'],
    [1023, '1023 B'],
    [1024, '1.0 KB'],
    [1536, '1.5 KB'],
    [1024 * 1024 - 1, '1024.0 KB'],
    [1024 * 1024, '1.0 MB'],
    [25 * 1024 * 1024, '25.0 MB'],
  ])('%i -> %s', (bytes, text) => {
    expect(formatBytes(bytes)).toBe(text);
  });
});

describe('fileKindLabel', () => {
  it.each([
    ['report.pdf', 'application/pdf', 'PDF'],
    ['a.b.tar', 'application/x-tar', 'TAR'],
    ['notes.markdown', 'text/markdown', 'MARKDOWN'],
    ['data.abcdefghi', 'application/zip', 'ZIP'],
    ['x.verylongext', 'application/zip', 'ZIP'],
    ['.bashrc', 'text/plain', 'PLAIN'],
    ['README', 'text/plain', 'PLAIN'],
    ['trailing.', 'application/json', 'JSON'],
    ['noext', 'weird', 'FILE'],
    ['noext', 'application/', 'FILE'],
  ])('%s (%s) -> %s', (filename, mime, label) => {
    expect(fileKindLabel(filename, mime)).toBe(label);
  });
});

describe('formatPostedAt', () => {
  it('prints the 2ch date in the display zone', () => {
    // 2026-12-18T10:22:03Z is 19:22:03 in Tokyo, a Friday.
    expect(formatPostedAt(Date.UTC(2026, 11, 18, 10, 22, 3))).toBe('2026/12/18(金) 19:22:03');
    expect(formatPostedAt(Date.UTC(2026, 0, 1, 15, 0, 0))).toBe('2026/01/02(金) 00:00:00');
  });
});

describe('isoOf', () => {
  it('is the ISO instant', () => {
    expect(isoOf(0)).toBe('1970-01-01T00:00:00.000Z');
  });
});
