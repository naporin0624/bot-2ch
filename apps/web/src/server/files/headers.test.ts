import { describe, expect, it } from 'vitest';
import { fileAttachment, imageAttachment, videoAttachment } from '../attachment.fixture';
import { encodeRFC5987, fileHeaders, partialHeaders, unsatisfiableHeaders } from './headers';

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
      'Accept-Ranges': 'bytes',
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
      'Accept-Ranges': 'bytes',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "sandbox; default-src 'none'",
      'Cross-Origin-Resource-Policy': 'same-origin',
      'Cache-Control': 'private, max-age=31536000, immutable',
      ETag: '"def456"',
    });
  });

  it('plays a video inline', () => {
    expect(fileHeaders(videoAttachment)).toEqual({
      'Content-Type': 'video/mp4',
      'Content-Length': '40055603',
      'Content-Disposition': "inline; filename*=UTF-8''demo.mp4",
      'Accept-Ranges': 'bytes',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "sandbox; default-src 'none'",
      'Cross-Origin-Resource-Policy': 'same-origin',
      'Cache-Control': 'private, max-age=31536000, immutable',
      ETag: '"fed789"',
    });
  });
});

describe('partialHeaders (206)', () => {
  it.each([
    { offset: 0, length: 1, range: 'bytes 0-0/40055603' },
    { offset: 100, length: 50, range: 'bytes 100-149/40055603' },
    { offset: 40_055_600, length: 3, range: 'bytes 40055600-40055602/40055603' },
  ])('$range', ({ offset, length, range }) => {
    expect(partialHeaders(videoAttachment, { offset, length })).toEqual({ ...fileHeaders(videoAttachment), 'Content-Length': String(length), 'Content-Range': range });
  });
});

describe('unsatisfiableHeaders (416)', () => {
  it('names the size and keeps the file sandboxed', () => {
    expect(unsatisfiableHeaders(videoAttachment)).toEqual({
      'Content-Range': 'bytes */40055603',
      'Accept-Ranges': 'bytes',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "sandbox; default-src 'none'",
      'Cross-Origin-Resource-Policy': 'same-origin',
    });
  });
});
