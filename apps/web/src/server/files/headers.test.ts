import { describe, expect, it } from 'vitest';
import { fileAttachment, imageAttachment } from '../attachment.fixture';
import { encodeRFC5987, fileHeaders } from './headers';

describe('encodeRFC5987', () => {
  it.each([
    ['cat.png', 'cat.png'],
    ["a'b(c)d*e", 'a%27b%28c%29d%2Ae'],
    ['日本 語.txt', '%E6%97%A5%E6%9C%AC%20%E8%AA%9E.txt'],
    ['a/b;c"d', 'a%2Fb%3Bc%22d'],
    ['a\ud800b.txt', 'a%EF%BF%BDb.txt'],
    ['a\udc00', 'a%EF%BF%BD'],
    ['\ud800a\ud800', '%EF%BF%BDa%EF%BF%BD'],
    ['😀.png', '%F0%9F%98%80.png'],
  ])('%j → %j', (value, expected) => {
    expect(encodeRFC5987(value)).toBe(expected);
  });
});

describe('fileHeaders', () => {
  it('serves an image inline', () => {
    expect(fileHeaders(imageAttachment)).toEqual({
      'Content-Type': 'image/png',
      'Content-Length': '1234',
      'Content-Disposition': "inline; filename*=UTF-8''cat.png",
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "sandbox; default-src 'none'",
      'Cross-Origin-Resource-Policy': 'same-origin',
      'Cache-Control': 'private, max-age=31536000, immutable',
      ETag: '"abc123"',
    });
  });

  it('always downloads any other file, even HTML', () => {
    expect(fileHeaders(fileAttachment)).toEqual({
      'Content-Type': 'text/html',
      'Content-Length': '99',
      'Content-Disposition': "attachment; filename*=UTF-8''report%20%28final%29%27s%2A.html",
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "sandbox; default-src 'none'",
      'Cross-Origin-Resource-Policy': 'same-origin',
      'Cache-Control': 'private, max-age=31536000, immutable',
      ETag: '"def456"',
    });
  });
});
