import { err, ok } from 'neverthrow';
import { describe, expect, it } from 'vitest';
import { AttachmentTooLargeError } from './errors';
import { MAX_UPLOAD_PARTS, MIN_PART_BYTES, PART_BYTES, checkPartNumbers, partLength, planParts } from './part-plan';
import { ValidationError } from './errors';

const MiB = 1024 * 1024;

describe('part plan constants (R2 multipart limits)', () => {
  it('keeps every part but the last at or over R2 minimum', () => {
    expect([MIN_PART_BYTES, PART_BYTES, MAX_UPLOAD_PARTS]).toEqual([5 * MiB, 8 * MiB, 10_000]);
  });
});

describe('planParts', () => {
  it.each([
    { bytes: 1, expected: { partBytes: 8 * MiB, partCount: 1 } },
    { bytes: 8 * MiB, expected: { partBytes: 8 * MiB, partCount: 1 } },
    { bytes: 8 * MiB + 1, expected: { partBytes: 8 * MiB, partCount: 2 } },
    { bytes: 50 * MiB, expected: { partBytes: 8 * MiB, partCount: 7 } },
    { bytes: 80_000 * MiB, expected: { partBytes: 8 * MiB, partCount: 10_000 } },
    { bytes: 80_000 * MiB + 1, expected: { partBytes: 9 * MiB, partCount: 8889 } },
  ])('$bytes bytes', ({ bytes, expected }) => {
    expect(planParts(bytes, Number.MAX_SAFE_INTEGER)).toEqual(ok(expected));
  });

  it('refuses a size over the limit', () => {
    expect(planParts(101, 100)).toEqual(err(new AttachmentTooLargeError(101, 100)));
    expect(planParts(100, 100)).toEqual(ok({ partBytes: 8 * MiB, partCount: 1 }));
  });
});

describe('partLength', () => {
  const plan = { partBytes: 8 * MiB, partCount: 3 };
  it.each([
    { partNumber: 1, expected: 8 * MiB },
    { partNumber: 2, expected: 8 * MiB },
    { partNumber: 3, expected: 20 * MiB - 16 * MiB },
  ])('part $partNumber of 20 MiB', ({ partNumber, expected }) => {
    expect(partLength(plan, 20 * MiB, partNumber)).toBe(expected);
  });
});

describe('checkPartNumbers (complete_attachment_upload must name every part once)', () => {
  const missing = (count: number) => err(new ValidationError([{ path: 'parts', message: `give every part from 1 to ${count} exactly once` }]));

  it.each([
    { numbers: [1], bytes: 1, expected: ok(undefined) },
    { numbers: [1, 2, 3], bytes: 20 * MiB, expected: ok(undefined) },
    { numbers: [3, 1, 2], bytes: 20 * MiB, expected: ok(undefined) },
    { numbers: [1, 2], bytes: 20 * MiB, expected: missing(3) },
    { numbers: [1, 2, 3, 4], bytes: 20 * MiB, expected: missing(3) },
    { numbers: [1, 1, 3], bytes: 20 * MiB, expected: missing(3) },
    { numbers: [2, 3, 4], bytes: 20 * MiB, expected: missing(3) },
    { numbers: [0, 1, 2], bytes: 20 * MiB, expected: missing(3) },
    { numbers: [], bytes: 1, expected: missing(1) },
  ])('$numbers for $bytes bytes', ({ numbers, bytes, expected }) => {
    expect(checkPartNumbers(numbers, bytes)).toEqual(expected);
  });
});
