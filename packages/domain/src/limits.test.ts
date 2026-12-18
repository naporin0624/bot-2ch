import { err, ok } from 'neverthrow';
import { describe, expect, it } from 'vitest';
import { BodyTooLargeError, ValidationError } from './errors';
import {
  ATTACHMENT_TTL_MS,
  DEFAULT_LIMITS,
  DEFAULT_READ_MAX_CHARS,
  EXCERPT_CHARS,
  INLINE_BODY_MAX_BYTES,
  MAX_ATTACHMENTS_PER_POST,
  MAX_BASE64_ATTACHMENT_BYTES,
  MAX_POSTS_PER_THREAD,
  REQUEST_SLACK_BYTES,
  checkBody,
  excerptOf,
  parseLimits,
  requestBodyLimit,
  utf8ByteLength,
} from './limits';

const KiB = 1024;
const MiB = 1024 * KiB;

describe('constants (design spec R4, Q4, Q5, §5, §8.1, §14)', () => {
  it('match the design', () => {
    expect({
      MAX_POSTS_PER_THREAD,
      MAX_ATTACHMENTS_PER_POST,
      ATTACHMENT_TTL_MS,
      INLINE_BODY_MAX_BYTES,
      EXCERPT_CHARS,
      DEFAULT_READ_MAX_CHARS,
      MAX_BASE64_ATTACHMENT_BYTES,
      REQUEST_SLACK_BYTES,
    }).toEqual({
      MAX_POSTS_PER_THREAD: 1000,
      MAX_ATTACHMENTS_PER_POST: 4,
      ATTACHMENT_TTL_MS: 86_400_000,
      INLINE_BODY_MAX_BYTES: 64 * KiB,
      EXCERPT_CHARS: 280,
      DEFAULT_READ_MAX_CHARS: 20_000,
      MAX_BASE64_ATTACHMENT_BYTES: 5 * MiB,
      REQUEST_SLACK_BYTES: 64 * KiB,
    });
    expect(DEFAULT_LIMITS).toEqual({ maxBodyBytes: MiB, maxImageBytes: 10 * MiB, maxAttachmentBytes: 25 * MiB });
  });
});

describe('utf8ByteLength', () => {
  it.each<{ text: string; expected: number }>([
    { text: '', expected: 0 },
    { text: 'abc', expected: 3 },
    { text: 'é', expected: 2 },
    { text: 'あ', expected: 3 },
    { text: '𩸽', expected: 4 },
    { text: 'aあ𩸽', expected: 8 },
  ])('$text → $expected', ({ text, expected }) => {
    expect(utf8ByteLength(text)).toBe(expected);
  });
});

describe('checkBody', () => {
  it.each<{ name: string; body: string; maxBytes: number; expected: ReturnType<typeof checkBody> }>([
    { name: 'empty body is inline', body: '', maxBytes: MiB, expected: ok({ bytes: 0, storage: 'inline' }) },
    { name: 'exactly 64 KiB stays inline', body: 'a'.repeat(INLINE_BODY_MAX_BYTES), maxBytes: MiB, expected: ok({ bytes: INLINE_BODY_MAX_BYTES, storage: 'inline' }) },
    { name: 'one byte over 64 KiB goes to R2', body: 'a'.repeat(INLINE_BODY_MAX_BYTES + 1), maxBytes: MiB, expected: ok({ bytes: INLINE_BODY_MAX_BYTES + 1, storage: 'r2' }) },
    { name: 'exactly the limit is accepted', body: 'a'.repeat(100), maxBytes: 100, expected: ok({ bytes: 100, storage: 'inline' }) },
    { name: 'one byte over the limit is rejected', body: 'a'.repeat(101), maxBytes: 100, expected: err(new BodyTooLargeError(101, 100)) },
    { name: 'bytes, not characters, are counted', body: 'あ'.repeat(34), maxBytes: 100, expected: err(new BodyTooLargeError(102, 100)) },
  ])('$name', ({ body, maxBytes, expected }) => {
    expect(checkBody(body, maxBytes)).toEqual(expected);
  });
});

describe('excerptOf', () => {
  it('keeps a short body whole', () => {
    expect(excerptOf('こんにちは')).toBe('こんにちは');
  });

  it('cuts at 280 characters', () => {
    expect(excerptOf('a'.repeat(281))).toBe('a'.repeat(280));
  });

  it('keeps exactly 280 characters', () => {
    expect(excerptOf('a'.repeat(280))).toBe('a'.repeat(280));
  });

  it('never splits a surrogate pair', () => {
    expect(excerptOf('𩸽'.repeat(300))).toBe('𩸽'.repeat(280));
  });
});

describe('parseLimits (wrangler vars, design spec §14)', () => {
  it('uses the defaults when nothing is set', () => {
    expect(parseLimits({})).toEqual(ok(DEFAULT_LIMITS));
  });

  it('uses the defaults for empty strings', () => {
    expect(parseLimits({ MAX_BODY_BYTES: '', MAX_IMAGE_BYTES: '', MAX_ATTACHMENT_BYTES: '' })).toEqual(ok(DEFAULT_LIMITS));
  });

  it('reads every var', () => {
    expect(parseLimits({ MAX_BODY_BYTES: '2048', MAX_IMAGE_BYTES: '4096', MAX_ATTACHMENT_BYTES: '8192' })).toEqual(ok({ maxBodyBytes: 2048, maxImageBytes: 4096, maxAttachmentBytes: 8192 }));
  });

  it('trims spaces', () => {
    expect(parseLimits({ MAX_BODY_BYTES: ' 2048 ' })).toEqual(ok({ ...DEFAULT_LIMITS, maxBodyBytes: 2048 }));
  });

  it.each(['abc', '-1', '0', '1.5', '1e6', '12abc', '9007199254740993'])('rejects %s', (value) => {
    expect(parseLimits({ MAX_IMAGE_BYTES: value })).toEqual(err(new ValidationError([{ path: 'MAX_IMAGE_BYTES', message: 'must be a positive integer (bytes)' }])));
  });

  it('reports every bad var', () => {
    expect(parseLimits({ MAX_BODY_BYTES: 'x', MAX_ATTACHMENT_BYTES: 'y' })).toEqual(
      err(
        new ValidationError([
          { path: 'MAX_BODY_BYTES', message: 'must be a positive integer (bytes)' },
          { path: 'MAX_ATTACHMENT_BYTES', message: 'must be a positive integer (bytes)' },
        ]),
      ),
    );
  });
});

describe('requestBodyLimit', () => {
  it('is the body limit + the base64-encoded attachment limit + slack', () => {
    expect(requestBodyLimit({ maxBodyBytes: 1000, maxImageBytes: 1, maxAttachmentBytes: 1 }, 300)).toBe(1000 + 400 + REQUEST_SLACK_BYTES);
  });

  it('rounds the base64 size up', () => {
    expect(requestBodyLimit({ maxBodyBytes: 0, maxImageBytes: 1, maxAttachmentBytes: 1 }, 1)).toBe(4 + REQUEST_SLACK_BYTES);
  });

  it('defaults to the 5 MiB base64 cap', () => {
    expect(requestBodyLimit(DEFAULT_LIMITS)).toBe(MiB + Math.ceil((5 * MiB) / 3) * 4 + REQUEST_SLACK_BYTES);
  });
});
