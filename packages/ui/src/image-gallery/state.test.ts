// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { CLOSED, canMove, transition } from './state';
import type { GalleryEvent, GalleryState } from './state';

const open = (index: number): GalleryState => ({ kind: 'open', index });
const IDS = ['a', 'b', 'c'];

describe('transition', () => {
  it.each<readonly [string, GalleryState, GalleryEvent, GalleryState]>([
    ['opens at the requested image', CLOSED, { kind: 'opened', imageID: 'b' }, open(1)],
    ['opens at the first image', CLOSED, { kind: 'opened', imageID: 'a' }, open(0)],
    ['opens at the last image', CLOSED, { kind: 'opened', imageID: 'c' }, open(2)],
    ['stays closed for an image not in the gallery', CLOSED, { kind: 'opened', imageID: 'z' }, CLOSED],
    ['ignores moves while closed', CLOSED, { kind: 'moved', step: 1 }, CLOSED],
    ['stays closed when closed again', CLOSED, { kind: 'closed' }, CLOSED],
    ['moves to the next image', open(0), { kind: 'moved', step: 1 }, open(1)],
    ['moves to the previous image', open(2), { kind: 'moved', step: -1 }, open(1)],
    ['stops at the last image', open(2), { kind: 'moved', step: 1 }, open(2)],
    ['stops at the first image', open(0), { kind: 'moved', step: -1 }, open(0)],
    ['jumps to another image while open', open(0), { kind: 'opened', imageID: 'c' }, open(2)],
    ['keeps the image when an unknown one is opened while open', open(1), { kind: 'opened', imageID: 'z' }, open(1)],
    ['closes', open(1), { kind: 'closed' }, CLOSED],
  ])('%s', (_name, state, event, next) => {
    expect(transition(state, event, IDS)).toEqual(next);
  });

  it('stays closed when the gallery is empty', () => {
    expect(transition(CLOSED, { kind: 'opened', imageID: 'a' }, [])).toEqual(CLOSED);
  });
});

describe('canMove', () => {
  it.each<readonly [string, GalleryState, 1 | -1, boolean]>([
    ['forward from the first', open(0), 1, true],
    ['back from the first', open(0), -1, false],
    ['forward from the middle', open(1), 1, true],
    ['back from the middle', open(1), -1, true],
    ['forward from the last', open(2), 1, false],
    ['back from the last', open(2), -1, true],
    ['forward while closed', CLOSED, 1, false],
    ['back while closed', CLOSED, -1, false],
  ])('%s', (_name, state, step, expected) => {
    expect(canMove(state, step, IDS.length)).toBe(expected);
  });
});
