import { err, ok } from 'neverthrow';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ValidationError } from './errors';
import type { BoardSlug, Trip } from './model';
import { MAX_EXCLUDED_BOARDS } from './read-params';
import { updatesCursorSchema } from './schemas';
import { decodeUpdatesToken, encodeUpdatesToken } from './updates-token';

const BOARD = 'dev' as BoardSlug;
const TRIP = 'AbCdEfGhIj' as Trip;
const invalid = err(new ValidationError([{ path: 'since', message: 'invalid cursor' }]));

/** g1_ + unpadded base64url of the text, built independently of the module under test. */
const token = (json: string): string => `g1_${btoa(json).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '')}`;

describe('encodeUpdatesToken', () => {
  it('writes g1_ and the unpadded base64url of {v, u, c, b, t} in that order', () => {
    expect(encodeUpdatesToken({ u: 123, c: 120, board: BOARD, trip: TRIP })).toBe('g1_eyJ2IjoxLCJ1IjoxMjMsImMiOjEyMCwiYiI6ImRldiIsInQiOiJBYkNkRWZHaElqIn0');
  });

  it('leaves out b and t when the position has no board or trip', () => {
    expect(encodeUpdatesToken({ u: 0, c: 0 })).toBe(token('{"v":1,"u":0,"c":0}'));
  });

  it('writes the excluded boards as x after t, sorted and without repeats', () => {
    const misc = 'misc' as BoardSlug;
    const canonical = token('{"v":1,"u":7,"c":3,"t":"AbCdEfGhIj","x":["dev","misc"]}');

    expect(encodeUpdatesToken({ u: 7, c: 3, trip: TRIP, excludeBoards: [BOARD, misc] })).toBe(canonical);
    expect(encodeUpdatesToken({ u: 7, c: 3, trip: TRIP, excludeBoards: [misc, BOARD, misc] })).toBe(canonical);
  });

  it('leaves out x when no board is excluded, so tokens from before exclude_board stay the same', () => {
    expect(encodeUpdatesToken({ u: 0, c: 0, excludeBoards: [] })).toBe(token('{"v":1,"u":0,"c":0}'));
  });

  it('writes o last for exclude_own, and leaves it out otherwise', () => {
    expect(encodeUpdatesToken({ u: 7, c: 3, trip: TRIP, excludeBoards: [BOARD], excludeOwn: true })).toBe(token('{"v":1,"u":7,"c":3,"t":"AbCdEfGhIj","x":["dev"],"o":true}'));
    expect(encodeUpdatesToken({ u: 7, c: 3, trip: TRIP, excludeOwn: undefined })).toBe(token('{"v":1,"u":7,"c":3,"t":"AbCdEfGhIj"}'));
  });

  it('fits the longest position into what `since` accepts', () => {
    const boards = Array.from({ length: MAX_EXCLUDED_BOARDS }, (_, i) => `${i}-very-long-board-slug-of-32-chr` as BoardSlug);
    const longest = { u: Number.MAX_SAFE_INTEGER, c: Number.MAX_SAFE_INTEGER, trip: TRIP, excludeBoards: boards, excludeOwn: true as const };
    const written = encodeUpdatesToken(longest);

    expect(boards.map((board) => board.length)).toEqual(boards.map(() => 32));
    expect(updatesCursorSchema.safeParse(written).success).toBe(true);
    expect(decodeUpdatesToken(written)).toEqual(ok(longest));
  });

  it('uses - and _ where base64 has + and /', () => {
    // Only characters outside a trip (? and ~) reach the sextets 62 and 63; the type alone does not stop them.
    expect(encodeUpdatesToken({ u: 0, c: 0, trip: '?~?~?~?~?~' as Trip })).toBe('g1_eyJ2IjoxLCJ1IjowLCJjIjowLCJ0IjoiP34_fj9-P34_fiJ9');
  });
});

describe('decodeUpdatesToken', () => {
  it.each([
    { u: 0, c: 0 },
    { u: 7, c: 3, board: BOARD },
    { u: 7, c: 3, trip: TRIP },
    { u: 7, c: 3, excludeBoards: [BOARD] },
    { u: 7, c: 3, trip: TRIP, excludeBoards: [BOARD, 'misc' as BoardSlug] },
    { u: 7, c: 3, board: BOARD, trip: TRIP, excludeOwn: true as const },
    { u: 123, c: 120, board: BOARD, trip: TRIP },
    { u: Number.MAX_SAFE_INTEGER, c: Number.MAX_SAFE_INTEGER, board: 'a-very-long-board-slug-of-32-chr' as BoardSlug, trip: '-_-_-_-_-_' as Trip },
  ])('reads back %j', (position) => {
    expect(decodeUpdatesToken(encodeUpdatesToken(position))).toEqual(ok(position));
  });

  it('reads a token with padding left out (one or two characters short of a multiple of 4)', () => {
    expect(decodeUpdatesToken(token('{"v":1,"u":1,"c":2}'))).toEqual(ok({ u: 1, c: 2 }));
    expect(decodeUpdatesToken(token('{"v":1,"u":10,"c":2}'))).toEqual(ok({ u: 10, c: 2 }));
    expect(decodeUpdatesToken(token('{"v":1,"u":100,"c":2}'))).toEqual(ok({ u: 100, c: 2 }));
  });

  it.each([
    ['another prefix', `u1_${token('{"v":1,"u":1,"c":1}').slice(3)}`],
    ['no prefix', token('{"v":1,"u":1,"c":1}').slice(3)],
    ['the prefix alone', 'g1_'],
    ['padding', `${token('{"v":1,"u":1,"c":2}')}=`],
    ['a + of base64', `${token('{"v":1,"u":1,"c":1}').slice(0, -1)}+`],
    ['a / of base64', `${token('{"v":1,"u":1,"c":1}').slice(0, -1)}/`],
    ['a space', `g1_ ${token('{"v":1,"u":1,"c":1}').slice(3)}`],
    ['a trailing character', `${token('{"v":1,"u":1,"c":1}')}x`],
    ['a length no base64 has', `${token('{"v":1,"u":1,"c":1}')}xyz`],
    ['keys in another order', token('{"u":1,"v":1,"c":1}')],
    ['spaces in the JSON', token('{"v":1, "u":1, "c":1}')],
    ['a number written another way', token('{"v":1,"u":1e1,"c":1}')],
    ['not JSON', token('{v:1,u:1,c:1}')],
    ['JSON that is not an object', token('[1,1,1]')],
    ['JSON null', token('null')],
    ['v 2', token('{"v":2,"u":1,"c":1}')],
    ['no v', token('{"u":1,"c":1}')],
    ['no u', token('{"v":1,"c":1}')],
    ['no c', token('{"v":1,"u":1}')],
    ['u -1', token('{"v":1,"u":-1,"c":1}')],
    ['c -1', token('{"v":1,"u":1,"c":-1}')],
    ['u 1.5', token('{"v":1,"u":1.5,"c":1}')],
    ['c 1.5', token('{"v":1,"u":1,"c":1.5}')],
    ['u 2^53', token(`{"v":1,"u":${2 ** 53},"c":1}`)],
    ['c 2^53', token(`{"v":1,"u":1,"c":${2 ** 53}}`)],
    ['u as text', token('{"v":1,"u":"1","c":1}')],
    ['an extra key', token('{"v":1,"u":1,"c":1,"x":1}')],
    ['x empty', token('{"v":1,"u":1,"c":1,"x":[]}')],
    ['x unsorted', token('{"v":1,"u":1,"c":1,"x":["misc","dev"]}')],
    ['x with a repeat', token('{"v":1,"u":1,"c":1,"x":["dev","dev"]}')],
    ['x not a slug', token('{"v":1,"u":1,"c":1,"x":["Dev"]}')],
    ['x of too many boards', token(`{"v":1,"u":1,"c":1,"x":${JSON.stringify(Array.from({ length: MAX_EXCLUDED_BOARDS + 1 }, (_, i) => `b${i}`))}}`)],
    ['b together with x', token('{"v":1,"u":1,"c":1,"b":"dev","x":["misc"]}')],
    ['o without t', token('{"v":1,"u":1,"c":1,"o":true}')],
    ['o false', token('{"v":1,"u":1,"c":1,"t":"AbCdEfGhIj","o":false}')],
    ['o before x', token('{"v":1,"u":1,"c":1,"t":"AbCdEfGhIj","o":true,"x":["dev"]}')],
    ['b null', token('{"v":1,"u":1,"c":1,"b":null}')],
    ['b not a slug', token('{"v":1,"u":1,"c":1,"b":"Dev"}')],
    ['b a reserved slug', token('{"v":1,"u":1,"c":1,"b":"api"}')],
    ['t of 9 characters', token('{"v":1,"u":1,"c":1,"t":"AbCdEfGhI"}')],
    ['t with a character outside base64url', token('{"v":1,"u":1,"c":1,"t":"AbCdEfGhI+"}')],
  ])('refuses %s', (_name, raw) => {
    expect(decodeUpdatesToken(raw)).toEqual(invalid);
  });
});

describe('decodeUpdatesToken on a runtime whose atob reads only the base64 alphabet', () => {
  afterEach(() => vi.restoreAllMocks());

  it('hands atob the standard alphabet: - and _ mapped back to + and /', () => {
    const atobSpy = vi.spyOn(globalThis, 'atob');
    // A valid position never has these sextets; the point is what atob is given, whatever the token then means.
    decodeUpdatesToken(token('{"v":1,"u":0,"c":0,"x":"?~?~?~>>>"}'));

    expect(atobSpy.mock.calls).toEqual([['eyJ2IjoxLCJ1IjowLCJjIjowLCJ4IjoiP34/fj9+Pj4+In0']]);
  });
});
