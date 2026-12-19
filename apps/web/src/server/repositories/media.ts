import { StorageUnavailableError } from '@bot-2ch/domain/errors';
import { ResultAsync } from 'neverthrow';

// Media Transformations through the MEDIA binding (issue #6). The server does not know a video's duration, so one
// spritesheet lets Media pick evenly spaced frames over the first min(duration, 60s).

export const FRAME_COUNT = 4;
export const FRAME_SHEET_WIDTH = 1280;

/** A JPEG sheet of FRAME_COUNT frames from the video bytes. */
export type FrameMaker = (video: ReadableStream<Uint8Array>) => ResultAsync<ReadableStream<Uint8Array>, StorageUnavailableError>;

const sheetOf = (media: MediaBinding, video: ReadableStream<Uint8Array>): Promise<ReadableStream<Uint8Array>> =>
  media.input(video).transform({ width: FRAME_SHEET_WIDTH, fit: 'scale-down' }).output({ mode: 'spritesheet', imageCount: FRAME_COUNT }).media();

/** input / transform / output can throw synchronously (account limits, bad input), so the whole chain is guarded. */
export const createFrameMaker =
  (media: MediaBinding): FrameMaker =>
  (video) =>
    ResultAsync.fromThrowable(sheetOf, (cause) => new StorageUnavailableError({ cause }))(media, video);
