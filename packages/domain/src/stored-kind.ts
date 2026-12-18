import type { AttachmentKind } from './model';

// D1's attachments.kind CHECK allows image / file only, and widening it means rebuilding a table post_attachments
// references. A video is stored as a file; its mime (detected from magic bytes, never declared) brings it back.

export type StoredKind = 'image' | 'file';

const PLAYABLE_VIDEO_MIMES: ReadonlySet<string> = new Set(['video/mp4', 'video/webm']);

export const storedKindOf = (kind: AttachmentKind): StoredKind => (kind === 'image' ? 'image' : 'file');

export const kindOfStored = (stored: StoredKind, mime: string): AttachmentKind => {
  if (stored === 'image') return 'image';
  return PLAYABLE_VIDEO_MIMES.has(mime) ? 'video' : 'file';
};
