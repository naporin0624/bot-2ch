import { describe, expect, it } from 'vitest';
import { MAX_BOXES, videoSize } from './video-size';

const ascii = (text: string): readonly number[] => Array.from(text, (char) => char.charCodeAt(0));
const u32 = (value: number): readonly number[] => [(value >>> 24) & 0xff, (value >>> 16) & 0xff, (value >>> 8) & 0xff, value & 0xff];
const box = (type: string, ...payload: readonly (readonly number[])[]): readonly number[] => {
  const body = payload.flat();
  return [...u32(8 + body.length), ...ascii(type), ...body];
};
/** A 64-bit size box: size field 1, then the size as a 64-bit integer. */
const largeBox = (type: string, high: number, ...payload: readonly (readonly number[])[]): readonly number[] => {
  const body = payload.flat();
  return [...u32(1), ...ascii(type), ...u32(high), ...u32(16 + body.length), ...body];
};
const zeros = (length: number): readonly number[] => Array.from({ length }, () => 0);
const ONE = 0x0001_0000;
const MINUS_ONE = 0xffff_0000;
/** The tkhd matrix's a, b, c, d (16.16 fixed); u, v, x, y stay 0 and w is 1.0 (2.30 fixed). */
const matrix = (a: number, b: number, c: number, d: number): readonly number[] => [a, b, 0, c, d, 0, 0, 0, 0x4000_0000].flatMap(u32);
const IDENTITY = matrix(ONE, 0, 0, ONE);
/** tkhd with 16.16 fixed width / height; version 1 has 64-bit times and duration. */
const tkhd = (version: 0 | 1, width: number, height: number, transform: readonly number[] = IDENTITY): readonly number[] =>
  box('tkhd', [version, 0, 0, 7], zeros(version === 0 ? 20 : 32), zeros(16), transform, u32(Math.round(width * 65_536)), u32(Math.round(height * 65_536)));
const free = box('free');
const frees = (count: number): readonly number[] => Array.from({ length: count }, () => free).flat();
/** A 64-bit size box declaring `large` bytes, followed by nothing of its own. */
const largeHeader = (type: string, large: number): readonly number[] => [...u32(1), ...ascii(type), ...u32(0), ...u32(large)];
const ftyp = box('ftyp', ascii('isom'), u32(512), ascii('isom'));
const head = (...boxes: readonly (readonly number[])[]): Uint8Array => Uint8Array.from(boxes.flat());

describe('videoSize', () => {
  it.each<{ name: string; head: Uint8Array; expected: { width: number; height: number } | undefined }>([
    { name: 'tkhd v0 in moov/trak', head: head(ftyp, box('moov', box('mvhd', zeros(100)), box('trak', tkhd(0, 1280, 720)))), expected: { width: 1280, height: 720 } },
    { name: 'tkhd v1', head: head(ftyp, box('moov', box('trak', tkhd(1, 1920, 1080)))), expected: { width: 1920, height: 1080 } },
    { name: 'skips an audio track (0 x 0)', head: head(ftyp, box('moov', box('trak', tkhd(0, 0, 0)), box('trak', tkhd(0, 640, 360)))), expected: { width: 640, height: 360 } },
    { name: 'skips boxes before moov', head: head(ftyp, box('free', zeros(30)), box('moov', box('trak', box('edts', zeros(4)), tkhd(0, 320, 240)))), expected: { width: 320, height: 240 } },
    { name: 'reads a 64-bit sized box', head: head(ftyp, largeBox('moov', 0, box('trak', tkhd(0, 800, 600)))), expected: { width: 800, height: 600 } },
    { name: 'moov after the head (mdat first)', head: head(ftyp, box('mdat', zeros(4))).subarray(0, 30), expected: undefined },
    { name: 'mdat larger than the head', head: head(ftyp, [...u32(1_000_000), ...ascii('mdat')]), expected: undefined },
    { name: 'a 64-bit box over 4 GiB', head: head(ftyp, largeBox('moov', 1, box('trak', tkhd(0, 800, 600)))), expected: undefined },
    { name: 'a truncated tkhd', head: head(ftyp, box('moov', box('trak', tkhd(0, 800, 600)))).subarray(0, 60), expected: undefined },
    { name: 'a box smaller than its header', head: head(ftyp, [...u32(4), ...ascii('moov')]), expected: undefined },
    { name: 'only audio tracks', head: head(ftyp, box('moov', box('trak', tkhd(0, 0, 0)))), expected: undefined },
    { name: 'a zero width', head: head(ftyp, box('moov', box('trak', tkhd(0, 0, 600)))), expected: undefined },
    { name: 'a zero height', head: head(ftyp, box('moov', box('trak', tkhd(0, 800, 0)))), expected: undefined },
    { name: 'no boxes', head: new Uint8Array(0), expected: undefined },
    { name: 'drops the fraction of a 16.16 size', head: head(ftyp, box('moov', box('trak', tkhd(0, 1280.75, 720.5)))), expected: { width: 1280, height: 720 } },
    { name: 'walks past a box of 256 bytes or more', head: head(ftyp, box('free', zeros(300)), box('moov', box('trak', tkhd(0, 640, 480)))), expected: { width: 640, height: 480 } },
    { name: 'walks past a header-only box', head: head(ftyp, box('free'), box('moov', box('trak', tkhd(0, 640, 480)))), expected: { width: 640, height: 480 } },
    { name: 'walks past a header-only 64-bit box', head: head(ftyp, largeHeader('free', 16), box('moov', box('trak', tkhd(0, 640, 480)))), expected: { width: 640, height: 480 } },
    { name: 'stops at a box smaller than its header, even if a moov follows', head: head(ftyp, u32(4), box('moov', box('trak', tkhd(0, 640, 480)))), expected: undefined },
    { name: 'ignores a trak outside moov', head: head(ftyp, largeHeader('moov', 16), box('trak', tkhd(0, 640, 480))), expected: undefined },
    { name: 'ignores a tkhd outside a trak', head: head(ftyp, box('moov', box('udta', tkhd(0, 1, 1)), box('trak', tkhd(0, 640, 480)))), expected: { width: 640, height: 480 } },
    { name: 'skips a trak without tkhd', head: head(ftyp, box('moov', box('trak', box('edts', zeros(4))), box('trak', tkhd(0, 640, 480)))), expected: { width: 640, height: 480 } },
    {
      name: 'does not read past a tkhd cut short by its own size',
      head: head(
        ftyp,
        box(
          'moov',
          box('trak', box('tkhd', [0, 0, 0, 7], zeros(20))),
          box(
            'free',
            Array.from({ length: 100 }, () => 0x11),
          ),
        ),
      ),
      expected: undefined,
    },
    {
      name: 'does not read a height that lies past the tkhd',
      head: head(
        ftyp,
        box(
          'moov',
          box(
            'trak',
            box('tkhd', [0, 0, 0, 7], zeros(20), zeros(16), IDENTITY, u32(640 * 65_536)),
            Array.from({ length: 8 }, () => 0x11),
          ),
        ),
      ),
      expected: undefined,
    },
    { name: 'a 64-bit header cut by the end of the head', head: head(ftyp, [...u32(1), ...ascii('moov'), ...u32(0)]), expected: undefined },
  ])('$name', ({ head: bytes, expected }) => {
    expect(videoSize('video/mp4', bytes)).toEqual(expected);
  });

  it('a box whose size runs to the end of the file (size 0)', () => {
    expect(videoSize('video/mp4', head(ftyp, [...u32(0), ...ascii('moov'), ...box('trak', tkhd(0, 400, 300))]))).toEqual({ width: 400, height: 300 });
  });

  it.each<{ name: string; transform: readonly number[]; expected: { width: number; height: number } | undefined }>([
    { name: 'identity keeps the size', transform: IDENTITY, expected: { width: 1920, height: 1080 } },
    { name: 'a 180° turn keeps the size', transform: matrix(MINUS_ONE, 0, 0, MINUS_ONE), expected: { width: 1920, height: 1080 } },
    { name: 'a scale keeps the size', transform: matrix(2 * ONE, 0, 0, 2 * ONE), expected: { width: 1920, height: 1080 } },
    { name: 'a 90° turn swaps width and height', transform: matrix(0, ONE, MINUS_ONE, 0), expected: { width: 1080, height: 1920 } },
    { name: 'a 270° turn swaps width and height', transform: matrix(0, MINUS_ONE, ONE, 0), expected: { width: 1080, height: 1920 } },
    { name: 'a skew gives no size', transform: matrix(ONE, ONE, 0, ONE), expected: undefined },
    { name: 'a skew with a 0 diagonal on one side gives no size', transform: matrix(0, ONE, 0, ONE), expected: undefined },
    { name: 'a turn missing one side gives no size', transform: matrix(0, 0, ONE, 0), expected: undefined },
    { name: 'a flat matrix missing d gives no size', transform: matrix(ONE, 0, 0, 0), expected: undefined },
    { name: 'a zero matrix gives no size', transform: matrix(0, 0, 0, 0), expected: undefined },
    { name: 'a flat matrix with c gives no size', transform: matrix(ONE, 0, ONE, ONE), expected: undefined },
    { name: 'a flat matrix missing a gives no size', transform: matrix(0, 0, 0, ONE), expected: undefined },
    { name: 'a turn with a gives no size', transform: matrix(ONE, ONE, MINUS_ONE, 0), expected: undefined },
    { name: 'a turn with d gives no size', transform: matrix(0, ONE, MINUS_ONE, ONE), expected: undefined },
    { name: 'a turn missing c gives no size', transform: matrix(0, ONE, 0, 0), expected: undefined },
  ])('tkhd matrix: $name', ({ transform, expected }) => {
    expect(videoSize('video/mp4', head(ftyp, box('moov', box('trak', tkhd(0, 1920, 1080, transform)))))).toEqual(expected);
    expect(videoSize('video/mp4', head(ftyp, box('moov', box('trak', tkhd(1, 1920, 1080, transform)))))).toEqual(expected);
  });

  it('walks a head packed with 8-byte boxes without throwing', () => {
    const packed = head(ftyp, frees((64 * 1024 - ftyp.length) / 8 - 1));
    expect(() => videoSize('video/mp4', packed)).not.toThrow();
    expect(videoSize('video/mp4', packed)).toBeUndefined();
  });

  it.each([
    { name: 'finds moov as the last box it looks at', before: MAX_BOXES - 2, expected: { width: 640, height: 480 } },
    { name: 'stops looking after MAX_BOXES boxes', before: MAX_BOXES - 1, expected: undefined },
  ])('$name', ({ before, expected }) => {
    expect(videoSize('video/mp4', head(ftyp, frees(before), box('moov', box('trak', tkhd(0, 640, 480)))))).toEqual(expected);
  });

  it('caps the children of moov too', () => {
    expect(videoSize('video/mp4', head(ftyp, box('moov', frees(MAX_BOXES - 1), box('trak', tkhd(0, 640, 480)))))).toEqual({ width: 640, height: 480 });
    expect(videoSize('video/mp4', head(ftyp, box('moov', frees(MAX_BOXES), box('trak', tkhd(0, 640, 480)))))).toBeUndefined();
  });

  it('does not read WebM sizes', () => {
    expect(videoSize('video/webm', head(ftyp, box('moov', box('trak', tkhd(0, 400, 300)))))).toBeUndefined();
  });
});
