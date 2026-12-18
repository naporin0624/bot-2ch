import { describe, expect, it } from 'vitest';
import { imageSize } from './image-size';

const bytes = (...values: readonly number[]) => new Uint8Array(values);
const ascii = (text: string) => Array.from(text, (char) => char.charCodeAt(0));

// 0x0102 = 258, 0x0304 = 772
const png = bytes(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, ...ascii('IHDR'), 0, 0, 0x01, 0x02, 0, 0, 0x03, 0x04);
const pngHuge = bytes(...png.subarray(0, 16), 0x01, 0x00, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00);
const gif = bytes(...ascii('GIF89a'), 0x02, 0x01, 0x04, 0x03);
const riff = (chunk: string, ...rest: readonly number[]) => bytes(...ascii('RIFF'), 0, 0, 0, 0, ...ascii('WEBP'), ...ascii(chunk), ...rest);

describe('imageSize', () => {
  it('reads PNG IHDR (big-endian 32-bit)', () => {
    expect(imageSize('image/png', png)).toEqual({ width: 258, height: 772 });
    expect(imageSize('image/png', pngHuge)).toEqual({ width: 16_777_216, height: 65_536 });
  });

  it('reads the GIF logical screen (little-endian)', () => {
    expect(imageSize('image/gif', gif)).toEqual({ width: 258, height: 772 });
  });

  it('reads lossy WebP (14-bit fields)', () => {
    const head = riff('VP8 ', 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0x02, 0xc1, 0x04, 0xc3);
    expect(imageSize('image/webp', head)).toEqual({ width: 0x0102, height: 0x0304 });
  });

  it('reads lossless WebP (14-bit packed fields plus one)', () => {
    // width-1 = 257 = 0b00_0001_0000_0001, height-1 = 771
    const w = 257;
    const h = 771;
    const b0 = w & 0xff;
    const b1 = ((w >> 8) & 0x3f) | ((h & 0x03) << 6);
    const b2 = (h >> 2) & 0xff;
    const b3 = (h >> 10) & 0x0f;
    const head = riff('VP8L', 0, 0, 0, 0, 0x2f, b0, b1, b2, b3);
    expect(imageSize('image/webp', head)).toEqual({ width: 258, height: 772 });
  });

  it('reads extended WebP (24-bit fields plus one)', () => {
    const head = riff('VP8X', 0, 0, 0, 0, 0, 0, 0, 0, 0x01, 0x01, 0x01, 0x03, 0x03, 0x00);
    expect(imageSize('image/webp', head)).toEqual({ width: 0x010102, height: 0x0304 });
  });

  it('gives up on an unknown WebP chunk', () => {
    expect(imageSize('image/webp', riff('ALPH', ...Array.from({ length: 20 }, () => 1)))).toBeUndefined();
  });

  it('walks JPEG segments to the start of frame, past fill bytes and standalone markers', () => {
    const app0 = [0xff, 0xe0, 0x00, 0x04, 0x00, 0x00];
    const fill = [0xff];
    const rst = [0xff, 0xd0];
    const sof = [0xff, 0xc2, 0x00, 0x11, 0x08, 0x03, 0x04, 0x01, 0x02];
    expect(imageSize('image/jpeg', bytes(0xff, 0xd8, ...app0, ...fill, ...rst, ...sof))).toEqual({ width: 258, height: 772 });
  });

  it.each([0xc4, 0xc8, 0xcc])('skips the non-frame marker 0x%s that looks like SOF', (marker) => {
    const table = [0xff, marker, 0x00, 0x07, 0x08, 0x09, 0x09, 0x09, 0x09];
    const sof = [0xff, 0xc0, 0x00, 0x11, 0x08, 0x03, 0x04, 0x01, 0x02];
    expect(imageSize('image/jpeg', bytes(0xff, 0xd8, ...table, ...sof))).toEqual({ width: 258, height: 772 });
  });

  it('steps over an empty segment (length 2)', () => {
    expect(imageSize('image/jpeg', bytes(0xff, 0xd8, 0xff, 0xfe, 0x00, 0x02, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x03, 0x04, 0x01, 0x02))).toEqual({ width: 258, height: 772 });
  });

  it.each([0x01, 0xd7, 0xd8])('treats marker 0x%s as standalone', (marker) => {
    const sof = [0xff, 0xcf, 0x00, 0x11, 0x08, 0x03, 0x04, 0x01, 0x02];
    expect(imageSize('image/jpeg', bytes(0xff, 0xd8, 0xff, marker, ...sof))).toEqual({ width: 258, height: 772 });
  });

  it.each([
    ['a head cut before the frame', bytes(0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0, 0)],
    ['a broken segment', bytes(0xff, 0xd8, 0x00, 0xe0, 0x00, 0x10)],
    ['a segment length below 2', bytes(0xff, 0xd8, 0xff, 0xe0, 0x00, 0x01, 0xff, 0xc0, 0, 0x11, 8, 0, 1, 0, 1)],
    ['a frame cut in its size', bytes(0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x03)],
    ['a segment cut in its length', bytes(0xff, 0xd8, 0xff, 0xe0, 0x00)],
    ['a frame cut in its width', bytes(0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x03, 0x04, 0x01)],
    ['a stray byte before a frame', bytes(0xff, 0xd8, 0x00, 0xc0, 0x00, 0x11, 0x08, 0x03, 0x04, 0x01, 0x02)],
  ])('gives up on JPEG with %s', (_name, head) => {
    expect(imageSize('image/jpeg', head)).toBeUndefined();
  });

  it.each([
    ['png', 'image/png', png.subarray(0, 23)],
    ['gif', 'image/gif', gif.subarray(0, 9)],
    ['gif low byte', 'image/gif', gif.subarray(0, 8)],
    ['lossy webp', 'image/webp', riff('VP8 ', 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0, 1)],
    ['lossy webp width', 'image/webp', riff('VP8 ', 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1)],
    ['lossless webp', 'image/webp', riff('VP8L', 0, 0, 0, 0, 0x2f, 1, 1, 1)],
    ['extended webp', 'image/webp', riff('VP8X', 0, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 1, 0)],
    ['extended webp width', 'image/webp', riff('VP8X', 0, 0, 0, 0, 0, 0, 0, 0, 1, 0)],
  ] as const)('gives up on a %s head that is too short', (_name, mime, head) => {
    expect(imageSize(mime, head)).toBeUndefined();
  });

  it('refuses a zero size', () => {
    expect(imageSize('image/gif', bytes(...ascii('GIF89a'), 0, 0, 1, 0))).toBeUndefined();
    expect(imageSize('image/gif', bytes(...ascii('GIF89a'), 1, 0, 0, 0))).toBeUndefined();
  });
});
