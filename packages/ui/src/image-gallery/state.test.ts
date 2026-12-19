// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { CLOSED, transition } from './state';
import type { GalleryEvent, GalleryState } from './state';

const open = (index: number): GalleryState => ({ kind: 'open', index });
const COUNT = 3;

describe('transition', () => {
  it.each<readonly [string, GalleryState, GalleryEvent, GalleryState]>([
    ['opens at the requested image', CLOSED, { kind: 'opened', index: 1 }, open(1)],
    ['opens at the first image', CLOSED, { kind: 'opened', index: 0 }, open(0)],
    ['opens at the last image', CLOSED, { kind: 'opened', index: 2 }, open(2)],
    ['stays closed for an index below the list', CLOSED, { kind: 'opened', index: -1 }, CLOSED],
    ['stays closed for an index past the list', CLOSED, { kind: 'opened', index: 3 }, CLOSED],
    ['ignores moves while closed', CLOSED, { kind: 'moved', step: 1 }, CLOSED],
    ['stays closed when closed again', CLOSED, { kind: 'closed' }, CLOSED],
    ['moves to the next image', open(0), { kind: 'moved', step: 1 }, open(1)],
    ['moves to the previous image', open(2), { kind: 'moved', step: -1 }, open(1)],
    ['stops at the last image', open(2), { kind: 'moved', step: 1 }, open(2)],
    ['stops at the first image', open(0), { kind: 'moved', step: -1 }, open(0)],
    ['jumps to another image while open', open(0), { kind: 'opened', index: 2 }, open(2)],
    ['keeps the image for an out-of-range open while open', open(1), { kind: 'opened', index: 5 }, open(1)],
    ['closes', open(1), { kind: 'closed' }, CLOSED],
  ])('%s', (_name, state, event, next) => {
    expect(transition(state, event, COUNT)).toEqual(next);
  });

  it('stays closed when the list is empty', () => {
    expect(transition(CLOSED, { kind: 'opened', index: 0 }, 0)).toEqual(CLOSED);
  });
});
