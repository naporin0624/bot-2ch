import type { BoardNotFoundError, StorageUnavailableError, ValidationError } from '@bot-2ch/domain/errors';
import { rankHot, ratePerDay, windowMs } from '@bot-2ch/domain/hot';
import type { HotSort, HotWindow } from '@bot-2ch/domain/hot';
import { decodeHotCursor, hotPage } from '@bot-2ch/domain/hot-cursor';
import type { HotCursor, HotOrder, HotPosition } from '@bot-2ch/domain/hot-cursor';
import { decodeLatestCursor, latestPage } from '@bot-2ch/domain/latest-cursor';
import type { LatestCursor } from '@bot-2ch/domain/latest-cursor';
import { mentionBounds, mentionPage } from '@bot-2ch/domain/mention-feed';
import type { MentionCursor, MentionSince } from '@bot-2ch/domain/mention-feed';
import type { BoardSlug, EpochMillis, Trip } from '@bot-2ch/domain/model';
import { HOT_PAGE, LATEST_PAGE, MENTIONS_PAGE } from '@bot-2ch/domain/social-params';
import { ok, okAsync } from 'neverthrow';
import type { Result, ResultAsync } from 'neverthrow';
import type { BoardActivity, BoardActivityRepository, BoardRepository, HotRepository, HotRow, LatestRepository, MentionRepository, PostSummaryRow, LatestTextMatch } from '../../repositories/ports';
import { checkQuery, MIN_FULL_TEXT_CHARS, SHORT_QUERY_WINDOW_MS, toLikePattern, toPhrase } from '../search';

// get_mentions, latest_posts and hot_threads (plan docs/superpowers/plans/2026-12-19-social.md). Read only: no state.

export type MentionsInput = { readonly trip: Trip; readonly since?: MentionSince; readonly cursor?: MentionCursor; readonly limit?: number };
export type Mentions = { readonly mentions: readonly PostSummaryRow[]; readonly nextCursor: MentionCursor | null; readonly nextSince: MentionSince };

export type LatestInput = { readonly query?: string; readonly board?: BoardSlug; readonly trip?: Trip; readonly limit?: number; readonly cursor?: string };
export type LatestPosts = { readonly posts: readonly PostSummaryRow[]; readonly nextCursor: LatestCursor | null };

export type HotInput = { readonly window: HotWindow; readonly sort: HotSort; readonly query?: string; readonly board?: BoardSlug; readonly limit?: number; readonly cursor?: string };
export type HotThread = HotRow & { readonly ratePerDay: number };
export type HotThreads = { readonly threads: readonly HotThread[]; readonly nextCursor: HotCursor | null };

type ReadError = ValidationError | StorageUnavailableError;

export interface SocialService {
  mentions(input: MentionsInput): ResultAsync<Mentions, ReadError>;
  latest(input: LatestInput): ResultAsync<LatestPosts, BoardNotFoundError | ReadError>;
  hot(input: HotInput): ResultAsync<HotThreads, BoardNotFoundError | ReadError>;
  /** The top page's board rows. */
  boardActivity(): ResultAsync<readonly BoardActivity[], StorageUnavailableError>;
}

/** Boards the top page lists at most. */
export const BOARD_ACTIVITY_LIMIT = 200;

export type SocialServiceDeps = {
  readonly boards: BoardRepository;
  readonly mentions: MentionRepository;
  readonly latest: LatestRepository;
  readonly hot: HotRepository;
  readonly activity: BoardActivityRepository;
  readonly now: () => EpochMillis;
};

const requireBoardIfGiven = (boards: BoardRepository, board: BoardSlug | undefined) => (board === undefined ? okAsync(undefined) : boards.require(board).map(() => undefined));

const optional = <T, R>(value: T | undefined, check: (value: T) => Result<R, ValidationError>): Result<R | undefined, ValidationError> => (value === undefined ? ok(undefined) : check(value));

const textMatch = (query: string, now: EpochMillis): LatestTextMatch =>
  Array.from(query).length >= MIN_FULL_TEXT_CHARS ? { kind: 'fullText', phrase: toPhrase(query) } : { kind: 'substring', pattern: toLikePattern(query), since: now - SHORT_QUERY_WINDOW_MS };

/** The first page ends the window now; a later page keeps the end its cursor carries, which must not be ahead of now. */
const hotPosition = (input: HotInput, order: HotOrder, now: EpochMillis): Result<{ readonly until: EpochMillis; readonly after?: HotPosition['after'] }, ValidationError> =>
  input.cursor === undefined ? ok({ until: now }) : decodeHotCursor(input.cursor, order, now);

const checkHot = (input: HotInput, order: HotOrder, now: EpochMillis) => hotPosition(input, order, now).andThen((position) => optional(input.query, checkQuery).map((query) => ({ position, query })));

const checkLatest = (input: LatestInput) => optional(input.cursor, decodeLatestCursor).andThen((before) => optional(input.query, checkQuery).map((query) => ({ before, query })));

const readHot = (deps: SocialServiceDeps, input: HotInput): ResultAsync<HotThreads, BoardNotFoundError | ReadError> => {
  const limit = input.limit ?? HOT_PAGE.default;
  const order: HotOrder = { sort: input.sort, window: input.window };
  return checkHot(input, order, deps.now())
    .asyncAndThen((checked) => requireBoardIfGiven(deps.boards, input.board).map(() => checked))
    .andThen(({ position, query }) =>
      deps.hot
        .hot(
          {
            since: position.until - windowMs(input.window),
            until: position.until,
            ...(input.board === undefined ? {} : { board: input.board }),
            ...(query === undefined ? {} : { titlePattern: toLikePattern(query) }),
          },
          input.sort,
          position.after,
          limit + 1,
        )
        .map((rows) => hotPage(rankHot(rows, limit + 1, input.sort), limit, order, position.until)),
    )
    .map(({ items, nextCursor }) => ({ threads: items.map((row) => ({ ...row, ratePerDay: ratePerDay(row.count, input.window) })), nextCursor }));
};

export const createSocialService = (deps: SocialServiceDeps): SocialService => ({
  mentions: (input) => {
    const limit = input.limit ?? MENTIONS_PAGE.default;
    return mentionBounds(input)
      .asyncAndThen((bounds) => deps.mentions.page(input.trip, bounds, limit + 1).map((rows) => mentionPage(rows, bounds, limit)))
      .map(({ items, nextCursor, nextSince }) => ({ mentions: items, nextCursor, nextSince }));
  },

  latest: (input) => {
    const limit = input.limit ?? LATEST_PAGE.default;
    return checkLatest(input)
      .asyncAndThen((checked) => requireBoardIfGiven(deps.boards, input.board).map(() => checked))
      .andThen(({ before, query }) =>
        deps.latest.latest(
          {
            ...(input.board === undefined ? {} : { board: input.board }),
            ...(input.trip === undefined ? {} : { trip: input.trip }),
            ...(query === undefined ? {} : { text: textMatch(query, deps.now()) }),
          },
          before,
          limit + 1,
        ),
      )
      .map((rows) => {
        const page = latestPage(rows, limit);
        return { posts: page.items, nextCursor: page.nextCursor };
      });
  },

  hot: (input) => readHot(deps, input),

  boardActivity: () => deps.activity.list(BOARD_ACTIVITY_LIMIT),
});
