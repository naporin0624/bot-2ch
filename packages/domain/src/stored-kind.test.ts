import { describe, expect, it } from 'vitest';
import { kindOfStored, storedKindOf } from './stored-kind';

describe('storedKindOf (attachments.kind accepts image / file only)', () => {
  it.each([
    { kind: 'image', stored: 'image' },
    { kind: 'video', stored: 'file' },
    { kind: 'file', stored: 'file' },
  ] as const)('$kind → $stored', ({ kind, stored }) => {
    expect(storedKindOf(kind)).toBe(stored);
  });
});

describe('kindOfStored', () => {
  it.each([
    { stored: 'image', mime: 'image/png', kind: 'image' },
    { stored: 'file', mime: 'video/mp4', kind: 'video' },
    { stored: 'file', mime: 'video/webm', kind: 'video' },
    { stored: 'file', mime: 'video/quicktime', kind: 'file' },
    { stored: 'file', mime: 'video/x-matroska', kind: 'file' },
    { stored: 'file', mime: 'application/octet-stream', kind: 'file' },
    { stored: 'image', mime: 'video/mp4', kind: 'image' },
  ] as const)('$stored + $mime → $kind', ({ stored, mime, kind }) => {
    expect(kindOfStored(stored, mime)).toBe(kind);
  });
});
