import { StorageUnavailableError } from '@bot-2ch/domain/errors';
import { err } from 'neverthrow';
import { describe, expect, it, vi } from 'vitest';
import { FRAME_COUNT, FRAME_SHEET_WIDTH, createFrameMaker } from './media';

const streamText = async (stream: ReadableStream<Uint8Array>): Promise<string> => new Response(stream).text();

const fakeMedia = (result: () => Promise<ReadableStream<Uint8Array>>) => {
  const output = vi.fn<MediaTransformationGenerator['output']>(() => ({
    media: result,
    response: vi.fn<MediaTransformationResult['response']>(),
    contentType: vi.fn<MediaTransformationResult['contentType']>(),
  }));
  const transform = vi.fn<MediaTransformer['transform']>(() => ({ output }));
  const input = vi.fn<MediaBinding['input']>(() => ({ transform, output: vi.fn<MediaTransformer['output']>() }));
  return { media: { input } satisfies MediaBinding, input, transform, output };
};

describe('createFrameMaker', () => {
  it('asks Media for a 4-frame spritesheet at most 1280 px wide, from the video stream', async () => {
    const { media, input, transform, output } = fakeMedia(async () => new Response('sheet').body ?? new ReadableStream());
    const video = new Response('video').body ?? new ReadableStream<Uint8Array>();

    const sheet = (await createFrameMaker(media)(video))._unsafeUnwrap();

    expect(await streamText(sheet)).toBe('sheet');
    expect(input).toHaveBeenCalledWith(video);
    expect(transform).toHaveBeenCalledWith({ width: FRAME_SHEET_WIDTH, fit: 'scale-down' });
    expect(output).toHaveBeenCalledWith({ mode: 'spritesheet', imageCount: FRAME_COUNT });
    expect([FRAME_COUNT, FRAME_SHEET_WIDTH]).toEqual([4, 1280]);
  });

  it('turns a Media failure into a storage error that keeps the cause', async () => {
    const boom = new Error('unsupported codec');
    const { media } = fakeMedia(async () => {
      throw boom;
    });

    const result = await createFrameMaker(media)(new ReadableStream());

    expect(result).toEqual(err(new StorageUnavailableError()));
    expect(result.mapErr((error) => error.cause)).toEqual(err(boom));
  });

  it.each(['input', 'transform', 'output'] as const)('turns a synchronous throw from %s() into a storage error instead of escaping', async (stage) => {
    const boom = new Error(`${stage} refused`);
    const thrower = () => {
      throw boom;
    };
    const { media, input, transform } = fakeMedia(async () => new ReadableStream());
    if (stage === 'input') input.mockImplementation(thrower);
    if (stage === 'transform') transform.mockImplementation(thrower);
    if (stage === 'output') transform.mockImplementation(() => ({ output: thrower }));

    const result = await createFrameMaker(media)(new ReadableStream());

    expect(result.mapErr((error) => [error.name, error.cause])).toEqual(err(['StorageUnavailableError', boom]));
  });
});
