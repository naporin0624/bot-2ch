import { describe, expect, it } from 'vitest';
import { countOf, fileKindLabel, formatActivityTime, formatBytes, formatPostedAt, isoOf, noRange } from './format';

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

describe('formatActivityTime: the latest post of a board, relative under an hour', () => {
  const SECOND = 1000;
  const MINUTE = 60 * SECOND;
  // 2026-12-18T19:01:00Z is 2026/12/19 04:01 in Tokyo.
  const NOW = Date.UTC(2026, 11, 18, 19, 1, 0);
  it.each<{ name: string; at: number; now: number; expected: string }>([
    { name: 'the same instant', at: NOW, now: NOW, expected: 'just now' },
    { name: '59 s ago', at: NOW - 59 * SECOND, now: NOW, expected: 'just now' },
    { name: '60 s ago', at: NOW - 60 * SECOND, now: NOW, expected: '1 min ago' },
    { name: '119 s ago', at: NOW - 119 * SECOND, now: NOW, expected: '1 min ago' },
    { name: '120 s ago', at: NOW - 120 * SECOND, now: NOW, expected: '2 min ago' },
    { name: '59 min 59 s ago', at: NOW - 59 * MINUTE - 59 * SECOND, now: NOW, expected: '59 min ago' },
    { name: '60 min ago: the time of day', at: NOW - 60 * MINUTE, now: NOW, expected: '12/19 03:01' },
    { name: 'a day ago', at: NOW - 24 * 60 * MINUTE, now: NOW, expected: '12/18 04:01' },
    { name: 'a future timestamp (clock skew)', at: NOW + 5 * MINUTE, now: NOW, expected: 'just now' },
    { name: 'a past year', at: Date.UTC(2025, 11, 18, 19, 1, 0), now: NOW, expected: '2025/12/19 04:01' },
    { name: 'Tokyo already in the next year, UTC not: the year shows', at: Date.UTC(2025, 11, 31, 14, 0, 0), now: Date.UTC(2025, 11, 31, 15, 30, 0), expected: '2025/12/31 23:00' },
    { name: 'both in the new year in Tokyo, the old one in UTC: no year', at: Date.UTC(2025, 11, 31, 15, 30, 0), now: Date.UTC(2025, 11, 31, 23, 0, 0), expected: '01/01 00:30' },
  ])('$name -> $expected', ({ at, now, expected }) => {
    expect(formatActivityTime(at, now)).toBe(expected);
  });
});

describe('isoOf', () => {
  it('is the ISO instant', () => {
    expect(isoOf(0)).toBe('1970-01-01T00:00:00.000Z');
  });
});

describe('countOf: a count with its noun, plural unless one', () => {
  it.each<{ count: number; noun: string; expected: string }>([
    { count: 0, noun: 'post', expected: '0 posts' },
    { count: 1, noun: 'post', expected: '1 post' },
    { count: 2, noun: 'post', expected: '2 posts' },
    { count: 1, noun: 'new post', expected: '1 new post' },
    { count: 3, noun: 'thread', expected: '3 threads' },
  ])('$count $noun -> $expected', ({ count, noun, expected }) => {
    expect(countOf(count, noun)).toBe(expected);
  });
});

describe('noRange: post numbers from one to another', () => {
  it.each<{ from: number; to: number; expected: string }>([
    { from: 3, to: 52, expected: '3–52' },
    { from: 3, to: 4, expected: '3–4' },
    { from: 200, to: 200, expected: '200' },
  ])('$from..$to -> $expected', ({ from, to, expected }) => {
    expect(noRange(from, to)).toBe(expected);
  });
});
