import type { ImageMIME } from '@bot-2ch/domain/attachment-kind';

// Pixel size from the first bytes of an image, for the inline embed (design spec §5). Pure: no decoding.
// `undefined` when the head is too short or malformed; the upload is then kept as a file.

export type ImageSize = { readonly width: number; readonly height: number };

const be16 = (head: Uint8Array, at: number): number | undefined => {
  const [high, low] = [head[at], head[at + 1]];
  return high === undefined || low === undefined ? undefined : high * 256 + low;
};

const le16 = (head: Uint8Array, at: number): number | undefined => {
  const [low, high] = [head[at], head[at + 1]];
  return high === undefined || low === undefined ? undefined : high * 256 + low;
};

const le24 = (head: Uint8Array, at: number): number | undefined => {
  const low = le16(head, at);
  const high = head[at + 2];
  return low === undefined || high === undefined ? undefined : high * 65_536 + low;
};

const be32 = (head: Uint8Array, at: number): number | undefined => {
  const high = be16(head, at);
  const low = be16(head, at + 2);
  return high === undefined || low === undefined ? undefined : high * 65_536 + low;
};

const sized = (width: number | undefined, height: number | undefined): ImageSize | undefined =>
  width === undefined || height === undefined || width === 0 || height === 0 ? undefined : { width, height };

/** IHDR: width and height as big-endian 32-bit integers at 16 and 20. */
const pngSize = (head: Uint8Array): ImageSize | undefined => sized(be32(head, 16), be32(head, 20));

/** Logical screen: little-endian 16-bit at 6 and 8. */
const gifSize = (head: Uint8Array): ImageSize | undefined => sized(le16(head, 6), le16(head, 8));

const chunkType = (head: Uint8Array): string => String.fromCharCode(...head.subarray(12, 16));

const vp8lSize = (head: Uint8Array): ImageSize | undefined => {
  const [b0, b1, b2, b3] = [head[21], head[22], head[23], head[24]];
  if (b0 === undefined || b1 === undefined || b2 === undefined || b3 === undefined) return undefined;
  return sized(1 + (((b1 & 0x3f) << 8) | b0), 1 + (((b3 & 0x0f) << 10) | (b2 << 2) | ((b1 & 0xc0) >> 6)));
};

const lossySize = (head: Uint8Array): ImageSize | undefined => {
  const width = le16(head, 26);
  const height = le16(head, 28);
  return sized(width === undefined ? undefined : width & 0x3fff, height === undefined ? undefined : height & 0x3fff);
};

const extendedSize = (head: Uint8Array): ImageSize | undefined => {
  const width = le24(head, 24);
  const height = le24(head, 27);
  return sized(width === undefined ? undefined : width + 1, height === undefined ? undefined : height + 1);
};

/** RIFF/WEBP: the first chunk is VP8 (lossy), VP8L (lossless) or VP8X (extended). */
const webpSize = (head: Uint8Array): ImageSize | undefined => {
  switch (chunkType(head)) {
    case 'VP8 ':
      return lossySize(head);
    case 'VP8L':
      return vp8lSize(head);
    case 'VP8X':
      return extendedSize(head);
    default:
      return undefined;
  }
};

/** Start-of-frame markers that carry the size (not DHT C4, JPG C8, DAC CC). */
const isStartOfFrame = (marker: number): boolean => marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;

/** Markers without a length field: TEM, RSTn, SOI. */
const isStandalone = (marker: number): boolean => marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8);

/** Walks the segments after SOI until a start-of-frame: height then width, big-endian, after its length and precision. */
const jpegSize = (head: Uint8Array): ImageSize | undefined => {
  let at = 2;
  while (at + 1 < head.length) {
    const marker = head[at + 1] ?? 0;
    if (head[at] !== 0xff) return undefined;
    if (marker === 0xff) {
      // Fill byte before the marker.
      at = at + 1;
      continue;
    }
    if (isStartOfFrame(marker)) return sized(be16(head, at + 7), be16(head, at + 5));
    if (isStandalone(marker)) {
      at = at + 2;
      continue;
    }
    const length = be16(head, at + 2);
    if (length === undefined || length < 2) return undefined;
    at = at + 2 + length;
  }
  return undefined;
};

export const imageSize = (mime: ImageMIME, head: Uint8Array): ImageSize | undefined => {
  switch (mime) {
    case 'image/png':
      return pngSize(head);
    case 'image/gif':
      return gifSize(head);
    case 'image/webp':
      return webpSize(head);
    case 'image/jpeg':
      return jpegSize(head);
    default: {
      const _exhaustive: never = mime;
      return _exhaustive;
    }
  }
};
