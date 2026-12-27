import { err, ok } from 'neverthrow';
import { describe, expect, it } from 'vitest';
import { encodeUpdatesCursor } from './cursor';
import { ValidationError } from './errors';
import type { BoardSlug, Trip, UpdatesCursor } from './model';
import { resolveUpdatesStart } from './resolve-updates-start';
import type { UpdatesStartInput } from './resolve-updates-start';
import { encodeUpdatesToken } from './updates-token';

const AT = 1_766_275_200_000;
const B = 'dev' as BoardSlug;
const OTHER_BOARD = 'misc' as BoardSlug;
const T = 'AbCdEfGhIj' as Trip;
const OTHER_TRIP = 'KlMnOpQrSt' as Trip;

const BOTH = { path: 'since_time', message: 'pass either since or since_time, not both' };
const BOARD_ON_GLOBAL = { path: 'board', message: 'this since follows all boards; omit board, or start again without since' };
const FOLLOWS_B = { path: 'board', message: 'this since follows board dev; pass board dev, or start again without since' };
const FOLLOWS_T = { path: 'trip', message: 'this since follows trip AbCdEfGhIj; omit trip, or start again without since' };
const INVALID = { path: 'since', message: 'invalid cursor' };

/** The result and its issues: toEqual on an Error compares the message only. */
const refusal = (input: UpdatesStartInput) => {
  const result = resolveUpdatesStart(input);
  return {
    result,
    issues: result.match(
      () => [],
      (error) => error.issues,
    ),
  };
};
const refused = (issue: { readonly path: string; readonly message: string }) => ({ result: err(new ValidationError([issue])), issues: [issue] });

describe('resolveUpdatesStart: the start (spec §5.3)', () => {
  it('starts from the recent posts without since or since_time, on the board and trip of the arguments', () => {
    expect(resolveUpdatesStart({})).toEqual(ok({ start: { kind: 'recent' } }));
    expect(resolveUpdatesStart({ board: B, trip: T })).toEqual(ok({ start: { kind: 'recent' }, board: B, trip: T }));
  });

  it('starts from the time of since_time, on the board and trip of the arguments', () => {
    expect(resolveUpdatesStart({ sinceTime: AT })).toEqual(ok({ start: { kind: 'time', at: AT } }));
    expect(resolveUpdatesStart({ sinceTime: 0, board: B, trip: T })).toEqual(ok({ start: { kind: 'time', at: 0 }, board: B, trip: T }));
  });

  it('starts both streams at X from a u1_X cursor', () => {
    expect(resolveUpdatesStart({ since: encodeUpdatesCursor(42) })).toEqual(ok({ start: { kind: 'at', u: 42, c: 42 } }));
    expect(resolveUpdatesStart({ since: encodeUpdatesCursor(0) })).toEqual(ok({ start: { kind: 'at', u: 0, c: 0 } }));
  });

  it('takes the board and trip of the arguments with a u1_ cursor, which binds neither', () => {
    expect(resolveUpdatesStart({ since: encodeUpdatesCursor(42), board: B, trip: T })).toEqual(ok({ start: { kind: 'at', u: 42, c: 42 }, board: B, trip: T }));
  });

  it('starts at u and c of a g1_ token, each on its own', () => {
    expect(resolveUpdatesStart({ since: encodeUpdatesToken({ u: 9, c: 4 }) })).toEqual(ok({ start: { kind: 'at', u: 9, c: 4 } }));
  });

  it('follows the board of a board-scoped token called with that board', () => {
    expect(resolveUpdatesStart({ since: encodeUpdatesToken({ u: 9, c: 4, board: B }), board: B })).toEqual(ok({ start: { kind: 'at', u: 9, c: 4 }, board: B }));
  });
});

describe('resolveUpdatesStart: the board of a g1_ token', () => {
  it('refuses a board with a token for all boards', () => {
    expect(refusal({ since: encodeUpdatesToken({ u: 9, c: 4 }), board: B })).toEqual(refused(BOARD_ON_GLOBAL));
  });

  it('refuses a board-scoped token called without a board', () => {
    expect(refusal({ since: encodeUpdatesToken({ u: 9, c: 4, board: B }) })).toEqual(refused(FOLLOWS_B));
  });

  it('refuses a board-scoped token called with another board', () => {
    expect(refusal({ since: encodeUpdatesToken({ u: 9, c: 4, board: B }), board: OTHER_BOARD })).toEqual(refused(FOLLOWS_B));
  });

  it('checks the board before the trip', () => {
    expect(refusal({ since: encodeUpdatesToken({ u: 9, c: 4, board: B, trip: T }), trip: OTHER_TRIP })).toEqual(refused(FOLLOWS_B));
  });
});

describe('resolveUpdatesStart: the trip of a g1_ token', () => {
  it('binds the trip of the arguments when the token has none', () => {
    expect(resolveUpdatesStart({ since: encodeUpdatesToken({ u: 9, c: 4 }), trip: T })).toEqual(ok({ start: { kind: 'at', u: 9, c: 4 }, trip: T }));
  });

  it('keeps no trip when neither the token nor the arguments have one', () => {
    expect(resolveUpdatesStart({ since: encodeUpdatesToken({ u: 9, c: 4 }) })).toEqual(ok({ start: { kind: 'at', u: 9, c: 4 } }));
  });

  it('follows the trip of the token without a trip argument', () => {
    expect(resolveUpdatesStart({ since: encodeUpdatesToken({ u: 9, c: 4, trip: T }) })).toEqual(ok({ start: { kind: 'at', u: 9, c: 4 }, trip: T }));
  });

  it('follows the trip of the token given the same trip', () => {
    expect(resolveUpdatesStart({ since: encodeUpdatesToken({ u: 9, c: 4, trip: T }), trip: T })).toEqual(ok({ start: { kind: 'at', u: 9, c: 4 }, trip: T }));
  });

  it('refuses another trip', () => {
    expect(refusal({ since: encodeUpdatesToken({ u: 9, c: 4, trip: T }), trip: OTHER_TRIP })).toEqual(refused(FOLLOWS_T));
  });

  it('follows both the board and the trip of a token that has them', () => {
    expect(resolveUpdatesStart({ since: encodeUpdatesToken({ u: 9, c: 4, board: B, trip: T }), board: B })).toEqual(ok({ start: { kind: 'at', u: 9, c: 4 }, board: B, trip: T }));
  });
});

describe('resolveUpdatesStart: the excluded boards of a g1_ token', () => {
  const BOTH_SCOPES = { path: 'exclude_board', message: 'pass either board or exclude_board, not both' };
  const EXCLUDES_NONE = { path: 'exclude_board', message: 'this since excludes no board; omit exclude_board, or start again without since (since_time picks where)' };
  const EXCLUDES_B = { path: 'exclude_board', message: 'this since excludes dev; pass exclude_board ["dev"], or start again without since (since_time picks where)' };
  const EXCLUDES_TWO = { path: 'exclude_board', message: 'this since excludes dev, misc; pass exclude_board ["dev","misc"], or start again without since (since_time picks where)' };
  const at = { kind: 'at', u: 9, c: 4 } as const;

  it('takes the excluded boards of the arguments without a g1_ token, sorted and without repeats', () => {
    expect(resolveUpdatesStart({ excludeBoards: [OTHER_BOARD, B, OTHER_BOARD], trip: T })).toEqual(ok({ start: { kind: 'recent' }, excludeBoards: [B, OTHER_BOARD], trip: T }));
    expect(resolveUpdatesStart({ sinceTime: AT, excludeBoards: [B] })).toEqual(ok({ start: { kind: 'time', at: AT }, excludeBoards: [B] }));
    expect(resolveUpdatesStart({ since: encodeUpdatesCursor(42), excludeBoards: [B] })).toEqual(ok({ start: { kind: 'at', u: 42, c: 42 }, excludeBoards: [B] }));
  });

  it('reads an empty list as no exclusion', () => {
    expect(resolveUpdatesStart({ excludeBoards: [] })).toEqual(ok({ start: { kind: 'recent' } }));
    expect(resolveUpdatesStart({ since: encodeUpdatesToken({ u: 9, c: 4 }), excludeBoards: [] })).toEqual(ok({ start: at }));
    expect(resolveUpdatesStart({ since: encodeUpdatesToken({ u: 9, c: 4, board: B }), board: B, excludeBoards: [] })).toEqual(ok({ start: at, board: B }));
  });

  it('follows the token given the same boards in any order', () => {
    const since = encodeUpdatesToken({ u: 9, c: 4, trip: T, excludeBoards: [B, OTHER_BOARD] });

    expect(resolveUpdatesStart({ since, excludeBoards: [OTHER_BOARD, B] })).toEqual(ok({ start: at, trip: T, excludeBoards: [B, OTHER_BOARD] }));
  });

  it.each([
    ['none on a token that excludes', { since: encodeUpdatesToken({ u: 9, c: 4, excludeBoards: [B] }) }, EXCLUDES_B],
    ['some on a token that excludes none', { since: encodeUpdatesToken({ u: 9, c: 4 }), excludeBoards: [B] }, EXCLUDES_NONE],
    ['others', { since: encodeUpdatesToken({ u: 9, c: 4, excludeBoards: [B] }), excludeBoards: [OTHER_BOARD] }, EXCLUDES_B],
    ['one more', { since: encodeUpdatesToken({ u: 9, c: 4, excludeBoards: [B] }), excludeBoards: [B, OTHER_BOARD] }, EXCLUDES_B],
    ['one less', { since: encodeUpdatesToken({ u: 9, c: 4, excludeBoards: [B, OTHER_BOARD] }), excludeBoards: [B] }, EXCLUDES_TWO],
  ])('refuses to change the excluded boards while paging: %s', (_name, input, issue) => {
    expect(refusal(input)).toEqual(refused(issue));
  });

  it('refuses a board with a token that excludes boards, on board', () => {
    expect(refusal({ since: encodeUpdatesToken({ u: 9, c: 4, excludeBoards: [B] }), board: OTHER_BOARD })).toEqual(refused(BOARD_ON_GLOBAL));
  });

  it('refuses board together with exclude_board, with or without a token', () => {
    expect(refusal({ board: B, excludeBoards: [OTHER_BOARD] })).toEqual(refused(BOTH_SCOPES));
    expect(refusal({ since: encodeUpdatesToken({ u: 9, c: 4, board: B }), board: B, excludeBoards: [OTHER_BOARD] })).toEqual(refused(BOTH_SCOPES));
  });

  it('checks the excluded boards before the trip', () => {
    expect(refusal({ since: encodeUpdatesToken({ u: 9, c: 4, trip: T, excludeBoards: [B] }), trip: OTHER_TRIP })).toEqual(refused(EXCLUDES_B));
  });
});

describe('resolveUpdatesStart: exclude_own', () => {
  const at = { kind: 'at', u: 9, c: 4 } as const;
  const NEEDS_TRIP = { path: 'exclude_own', message: 'exclude_own needs your trip; pass trip too' };
  const STAYS_ON = { path: 'exclude_own', message: 'this since leaves out your own threads; omit exclude_own, or start again without since (since_time picks where)' };
  const own = encodeUpdatesToken({ u: 9, c: 4, trip: T, excludeOwn: true });

  it.each([
    ['no since', {}, { kind: 'recent' }],
    ['since_time', { sinceTime: AT }, { kind: 'time', at: AT }],
    ['a u1_ cursor', { since: encodeUpdatesCursor(42) }, { kind: 'at', u: 42, c: 42 }],
    ['a token without it', { since: encodeUpdatesToken({ u: 9, c: 4, trip: T }) }, at],
    ['a token without a trip', { since: encodeUpdatesToken({ u: 9, c: 4 }) }, at],
  ])('turns on with %s, at the same position', (_name, input, start) => {
    expect(resolveUpdatesStart({ ...input, trip: T, excludeOwn: true })).toEqual(ok({ start, trip: T, excludeOwn: true }));
  });

  it('takes the trip of the token', () => {
    expect(resolveUpdatesStart({ since: encodeUpdatesToken({ u: 9, c: 4, trip: T }), excludeOwn: true })).toEqual(ok({ start: at, trip: T, excludeOwn: true }));
  });

  it.each([{}, { excludeOwn: true }])('stays on with a token that carries it: %j', (input) => {
    expect(resolveUpdatesStart({ since: own, ...input })).toEqual(ok({ start: at, trip: T, excludeOwn: true }));
  });

  it('reads false as off', () => {
    expect(resolveUpdatesStart({ trip: T, excludeOwn: false })).toEqual(ok({ start: { kind: 'recent' }, trip: T }));
    expect(resolveUpdatesStart({ since: encodeUpdatesToken({ u: 9, c: 4 }), excludeOwn: false })).toEqual(ok({ start: at }));
  });

  it('refuses to turn off while paging', () => {
    expect(refusal({ since: own, excludeOwn: false })).toEqual(refused(STAYS_ON));
  });

  it.each([{}, { sinceTime: AT }, { since: encodeUpdatesCursor(42) }, { since: encodeUpdatesToken({ u: 9, c: 4 }) }])('refuses it without a trip: %j', (input) => {
    expect(refusal({ ...input, excludeOwn: true })).toEqual(refused(NEEDS_TRIP));
  });
});

describe('resolveUpdatesStart: broken input', () => {
  it.each(['x1_0', 'g1_', 'g1_e30', 'u1_-1'])('refuses the broken cursor %j on since', (since) => {
    expect(refusal({ since: since as UpdatesCursor })).toEqual(refused(INVALID));
  });

  it.each([encodeUpdatesCursor(1), encodeUpdatesToken({ u: 1, c: 1 }), 'x1_0' as UpdatesCursor])('refuses since %j with since_time on since_time', (since) => {
    expect(refusal({ since, sinceTime: AT })).toEqual(refused(BOTH));
  });
});
