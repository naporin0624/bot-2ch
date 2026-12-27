import { err, ok } from 'neverthrow';
import type { Result } from 'neverthrow';
import { decodeUpdatesCursor } from './cursor';
import { ValidationError } from './errors';
import { canonicalBoards } from './excluded-boards';
import type { BoardSlug, EpochMillis, Trip, UpdatesCursor } from './model';
import { decodeUpdatesToken } from './updates-token';
import type { UpdatesPosition } from './updates-token';

/**
 * Where get_updates starts reading: after `u` (updates) and `c` (calls), from a time (resolved to a seq in the read's
 * snapshot), or the recent posts.
 */
export type UpdatesStart = { readonly kind: 'at'; readonly u: number; readonly c: number } | { readonly kind: 'recent' } | { readonly kind: 'time'; readonly at: EpochMillis };

/** What an answer and its next token follow: one board, or all but `excludeBoards` (canonical), and the calls of `trip`. */
type UpdatesScope = { readonly board?: BoardSlug; readonly excludeBoards?: readonly BoardSlug[]; readonly trip?: Trip };

/** `excludeOwn`: leave out the threads whose new posts are all by `trip`, which is then present. */
export type ResolvedUpdates = UpdatesScope & { readonly excludeOwn?: true; readonly start: UpdatesStart };

export type UpdatesStartInput = UpdatesScope & { readonly excludeOwn?: boolean; readonly since?: UpdatesCursor; readonly sinceTime?: EpochMillis };

const TOKEN_PREFIX = 'g1_';

const refuse = (path: string, message: string): ValidationError => new ValidationError([{ path, message }]);

const boardMismatch = (bound: BoardSlug | undefined): string =>
  bound === undefined ? 'this since follows all boards; omit board, or start again without since' : `this since follows board ${bound}; pass board ${bound}, or start again without since`;

const exclusionMismatch = (bound: readonly BoardSlug[] | undefined): string =>
  bound === undefined
    ? 'this since excludes no board; omit exclude_board, or start again without since (since_time picks where)'
    : `this since excludes ${bound.join(', ')}; pass exclude_board ${JSON.stringify(bound)}, or start again without since (since_time picks where)`;

/** Both lists are canonical, so equal sets spell the same. */
const sameBoards = (a: readonly BoardSlug[] | undefined, b: readonly BoardSlug[] | undefined): boolean => JSON.stringify(a) === JSON.stringify(b);

/** A g1_ token keeps its boards; its trip once it has one. */
const followToken = (token: UpdatesPosition, { board, excludeBoards, trip }: UpdatesScope): Result<ResolvedUpdates, ValidationError> => {
  if (token.board !== board) return err(refuse('board', boardMismatch(token.board)));
  if (!sameBoards(token.excludeBoards, excludeBoards)) return err(refuse('exclude_board', exclusionMismatch(token.excludeBoards)));
  if (token.trip !== undefined && trip !== undefined && token.trip !== trip) return err(refuse('trip', `this since follows trip ${token.trip}; omit trip, or start again without since`));
  return ok({ start: { kind: 'at', u: token.u, c: token.c }, board, excludeBoards, trip: token.trip ?? trip, excludeOwn: token.excludeOwn });
};

/** A u1_X cursor read both streams up to X and binds neither the boards nor the trip. */
const followSince = (since: UpdatesCursor, scope: UpdatesScope): Result<ResolvedUpdates, ValidationError> =>
  since.startsWith(TOKEN_PREFIX)
    ? decodeUpdatesToken(since).andThen((token) => followToken(token, scope))
    : decodeUpdatesCursor(since).map((seq) => ({ start: { kind: 'at', u: seq, c: seq }, ...scope }));

const resolveScope = ({ since, sinceTime, board, excludeBoards, trip }: Omit<UpdatesStartInput, 'excludeOwn'>): Result<ResolvedUpdates, ValidationError> => {
  const scope = { board, excludeBoards: canonicalBoards(excludeBoards), trip };
  if (since !== undefined && sinceTime !== undefined) return err(refuse('since_time', 'pass either since or since_time, not both'));
  if (scope.board !== undefined && scope.excludeBoards !== undefined) return err(refuse('exclude_board', 'pass either board or exclude_board, not both'));
  if (since !== undefined) return followSince(since, scope);
  return ok({ start: sinceTime === undefined ? { kind: 'recent' } : { kind: 'time', at: sinceTime }, ...scope });
};

/** exclude_own can start at any `since`: it skips no post by somebody else. Turning it off is refused, since the own posts already passed would not come back. */
const followExcludeOwn =
  (asked: boolean | undefined) =>
  (resolved: ResolvedUpdates): Result<ResolvedUpdates, ValidationError> => {
    if (resolved.excludeOwn === true && asked === false)
      return err(refuse('exclude_own', 'this since leaves out your own threads; omit exclude_own, or start again without since (since_time picks where)'));
    if (asked !== true) return ok(resolved);
    return resolved.trip === undefined ? err(refuse('exclude_own', 'exclude_own needs your trip; pass trip too')) : ok({ ...resolved, excludeOwn: true });
  };

/** design spec §5.3: the start, or why the arguments disagree with the token. */
export const resolveUpdatesStart = ({ excludeOwn, ...input }: UpdatesStartInput): Result<ResolvedUpdates, ValidationError> => resolveScope(input).andThen(followExcludeOwn(excludeOwn));
