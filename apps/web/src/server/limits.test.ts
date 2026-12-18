import { MAX_BASE64_ATTACHMENT_BYTES } from '@bot-2ch/domain/limits';
import { describe, expect, it } from 'vitest';
import { BASE64_UPLOAD_MAX_BYTES, DEFAULT_LIMITS, mcpBodyLimitBytes, readByteLimit, readLimits } from './limits';

describe('readByteLimit', () => {
  it.each([
    ['1048576', 1_048_576],
    ['1', 1],
    [' 42 ', 42],
    ['0', 7],
    ['-1', 7],
    ['1.5', 7],
    ['1e6', 7],
    ['abc', 7],
    ['', 7],
    [undefined, 7],
  ])('%j → %d (fallback 7)', (raw, expected) => {
    expect(readByteLimit(raw, 7)).toBe(expected);
  });
});

describe('readLimits', () => {
  it('reads the three byte limits from vars', () => {
    expect(readLimits({ MAX_BODY_BYTES: '10', MAX_IMAGE_BYTES: '20', MAX_ATTACHMENT_BYTES: '30' })).toEqual({
      maxBodyBytes: 10,
      maxImageBytes: 20,
      maxAttachmentBytes: 30,
    });
  });

  it('falls back to the design defaults for broken vars', () => {
    expect(readLimits({ MAX_BODY_BYTES: 'x', MAX_IMAGE_BYTES: '', MAX_ATTACHMENT_BYTES: '0' })).toEqual(DEFAULT_LIMITS);
    expect(DEFAULT_LIMITS).toEqual({ maxBodyBytes: 1_048_576, maxImageBytes: 52_428_800, maxAttachmentBytes: 52_428_800 });
  });
});

describe('mcpBodyLimitBytes', () => {
  it('allows the body, a base64 upload capped at the attachment limit, and 64 KiB of JSON overhead', () => {
    expect(mcpBodyLimitBytes({ maxBodyBytes: 100, maxImageBytes: 1, maxAttachmentBytes: 300 })).toBe(100 + 400 + 65_536);
  });

  it('rounds the base64 size up', () => {
    expect(mcpBodyLimitBytes({ maxBodyBytes: 0, maxImageBytes: 1, maxAttachmentBytes: 1 })).toBe(2 + 65_536);
  });

  it('caps the base64 upload at BASE64_UPLOAD_MAX_BYTES', () => {
    expect(BASE64_UPLOAD_MAX_BYTES).toBe(MAX_BASE64_ATTACHMENT_BYTES);
    expect(BASE64_UPLOAD_MAX_BYTES).toBe(5_242_880);
    expect(mcpBodyLimitBytes(DEFAULT_LIMITS)).toBe(1_048_576 + Math.ceil((5_242_880 * 4) / 3) + 65_536);
    expect(mcpBodyLimitBytes({ ...DEFAULT_LIMITS, maxAttachmentBytes: 5_242_880 })).toBe(mcpBodyLimitBytes(DEFAULT_LIMITS));
  });
});
