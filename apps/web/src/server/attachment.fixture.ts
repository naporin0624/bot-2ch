import type { AttachmentID, FileAttachment, ImageAttachment, VideoAttachment } from '@bot-2ch/domain/model';

export const IMAGE_ID = '01JFZ8Y3X5K7M9N0P1Q2R3S4T5' as AttachmentID;
export const FILE_ID = '01JFZ8Y3X5K7M9N0P1Q2R3S4T6' as AttachmentID;
export const VIDEO_ID = '01JFZ8Y3X5K7M9N0P1Q2R3S4T7' as AttachmentID;
export const SECOND_IMAGE_ID = '01JFZ8Y3X5K7M9N0P1Q2R3S4T8' as AttachmentID;

export const imageAttachment: ImageAttachment = {
  id: IMAGE_ID,
  kind: 'image',
  filename: 'cat.png',
  mime: 'image/png',
  bytes: 1234,
  sha256: 'abc123',
  createdAt: 1_700_000_000_000,
  state: { kind: 'attached', attachedAt: 1_700_000_000_500 },
  width: 640,
  height: 480,
  alt: 'a cat',
};

export const fileAttachment: FileAttachment = {
  id: FILE_ID,
  kind: 'file',
  filename: "report (final)'s*.html",
  mime: 'text/html',
  bytes: 99,
  sha256: 'def456',
  createdAt: 1_700_000_000_000,
  state: { kind: 'pending', expiresAt: 1_700_086_400_000 },
};

export const videoAttachment: VideoAttachment = {
  id: VIDEO_ID,
  kind: 'video',
  filename: 'demo.mp4',
  mime: 'video/mp4',
  bytes: 40_055_603,
  sha256: 'fed789',
  createdAt: 1_700_000_000_000,
  state: { kind: 'attached', attachedAt: 1_700_000_000_500 },
  width: 1280,
  height: 720,
};
