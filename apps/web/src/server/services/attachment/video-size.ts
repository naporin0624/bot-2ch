import type { VideoMIME } from '@bot-2ch/domain/attachment-kind';

// Display size of an MP4 from its head: the first video track's tkhd (moov/trak/tkhd). Only a faststart file keeps
// moov in the head; otherwise (and for WebM) the size stays unknown and the player sizes itself.

export type VideoSize = { readonly width: number; readonly height: number };

type Box = { readonly type: string; readonly body: number; readonly end: number };

/** A big-endian 32-bit integer, or undefined past the end of the head. */
const be32 = (head: Uint8Array, at: number): number | undefined => (at + 4 > head.length ? undefined : new DataView(head.buffer, head.byteOffset, head.byteLength).getUint32(at));

/** The box at `start`, or undefined when its header does not fit or its size is broken. Size 0 runs to `limit`. */
const boxAt = (head: Uint8Array, start: number, limit: number): Box | undefined => {
  if (start + 8 > limit) return undefined;
  const size = be32(head, start) ?? 0;
  const type = String.fromCharCode(...head.subarray(start + 4, start + 8));
  if (size === 0) return { type, body: start + 8, end: limit };
  if (size !== 1) return size < 8 ? undefined : { type, body: start + 8, end: start + size };
  // A 64-bit size: its high half must be 0 (nothing here is 4 GiB).
  const large = be32(head, start + 8) === 0 ? be32(head, start + 12) : undefined;
  return large === undefined || large < 16 ? undefined : { type, body: start + 16, end: start + large };
};

const boxesFrom = (head: Uint8Array, from: number, limit: number): readonly Box[] => {
  const box = boxAt(head, from, limit);
  return box === undefined ? [] : [box, ...boxesFrom(head, box.end, limit)];
};

/** The children of [from, to) as far as the head holds them. */
const childrenOf = (head: Uint8Array, from: number, to: number): readonly Box[] => boxesFrom(head, from, Math.min(to, head.length));

const childOf = (head: Uint8Array, parent: Box, type: string): Box | undefined => childrenOf(head, parent.body, parent.end).find((box) => box.type === type);

/** tkhd width / height (16.16 fixed) sit 76 bytes into a v0 body and 88 into a v1 body. */
const trackSize = (head: Uint8Array, tkhd: Box): VideoSize | undefined => {
  const at = tkhd.body + (head[tkhd.body] === 1 ? 88 : 76);
  if (at + 8 > tkhd.end) return undefined;
  const width = Math.floor((be32(head, at) ?? 0) / 65_536);
  const height = Math.floor((be32(head, at + 4) ?? 0) / 65_536);
  return width === 0 || height === 0 ? undefined : { width, height };
};

const mp4Size = (head: Uint8Array): VideoSize | undefined => {
  const moov = childrenOf(head, 0, head.length).find((box) => box.type === 'moov');
  if (moov === undefined) return undefined;
  return childrenOf(head, moov.body, moov.end)
    .filter((box) => box.type === 'trak')
    .map((trak) => childOf(head, trak, 'tkhd'))
    .map((tkhd) => (tkhd === undefined ? undefined : trackSize(head, tkhd)))
    .find((size) => size !== undefined);
};

export const videoSize = (mime: VideoMIME, head: Uint8Array): VideoSize | undefined => {
  switch (mime) {
    case 'video/mp4':
      return mp4Size(head);
    case 'video/webm':
      return undefined;
    default: {
      const _exhaustive: never = mime;
      return _exhaustive;
    }
  }
};
