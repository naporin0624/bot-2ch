import type { BoardNotFoundError, StorageUnavailableError, ValidationError } from '@bot-2ch/domain/errors';
import { rankHot, ratePerDay } from '@bot-2ch/domain/hot';
import type { HotCandidate, HotSort, HotWindow } from '@bot-2ch/domain/hot';
import { decodeHotCursor, hotCandidates, hotPage } from '@bot-2ch/domain/hot-cursor';
import type { HotCursor, HotOrder, HotPosition } from '@bot-2ch/domain/hot-cursor';
import { decodeLatestCursor, encodeLatestCursor, latestPage } from '@bot-2ch/domain/latest-cursor';
import type { LatestCursor } from '@bot-2ch/domain/latest-cursor';
import { mentionBounds, mentionPage } from '@bot-2ch/domain/mention-feed';
import type { MentionCursor, MentionSince } from '@bot-2ch/domain/mention-feed';
import type { BoardSlug, EpochMillis, Trip } from '@bot-2ch/domain/model';
import { HOT_PAGE, LATEST_PAGE, MENTIONS_PAGE } from '@bot-2ch/domain/social-params';
import { ok, okAsync } from 'neverthrow';
import type { Result, ResultAsync } from 'neverthrow';
import type {
  BoardActivity,
  BoardActivityRepository,
  BoardRepository,
  HotFilter,
  HotRepository,
  HotRow,
  LatestRepository,
  LatestRows,
  MentionRepository,
  MentionRow,
  PostSummaryRow,
  LatestTextMatch,
} from '../../repositories/ports';
import { checkQuery, recentStartOf, SHORT_QUERY_SCAN_LIMIT, SHORT_QUERY_WINDOW_MS, postTextMatchOf, textMatchOf, WALKED_POSTS } from '../search/keyword';
import type { SharedCounts } from '../shared-counts';

// get_mentions, latest_posts and hot_threads (plan docs/superpowers/plans/2026-12-19-social.md). Read only: no state.

export type MentionsInput = { readonly trip: Trip; readonly since?: MentionSince; readonly cursor?: MentionCursor; readonly limit?: number };
export type Mentions = { readonly mentions: readonly MentionRow[]; readonly nextCursor: MentionCursor | null; readonly nextSince: MentionSince };

export type LatestInput = { readonly query?: string; readonly board?: BoardSlug; readonly trip?: Trip; readonly limit?: number; readonly cursor?: string };
/** `searchedFrom`: a query looked only from here on so far. */
export type LatestPosts = { readonly posts: readonly PostSummaryRow[]; readonly nextCursor: LatestCursor | null; readonly searchedFrom?: EpochMillis };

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
  readonly counts: SharedCounts;
  readonly now: () => EpochMillis;
};

const requireBoardIfGiven = (boards: BoardRepository, board: BoardSlug | undefined) => (board === undefined ? okAsync(undefined) : boards.require(board).map(() => undefined));

const optional = <T, R>(value: T | undefined, check: (value: T) => Result<R, ValidationError>): Result<R | undefined, ValidationError> => (value === undefined ? ok(undefined) : check(value));

type LatestText = { readonly text?: LatestTextMatch; readonly start?: EpochMillis; readonly searchedFrom?: EpochMillis };

/** The text filter of a checked query, and where it starts to look when it does not look at every post. */
const latestText = ({ latest, now }: SocialServiceDeps, query: string | undefined, start: EpochMillis | undefined): ResultAsync<LatestText, StorageUnavailableError> => {
  if (query === undefined) return okAsync({});
  const match = postTextMatchOf(query);
  switch (match.kind) {
    case 'fullText':
      return okAsync({ text: match });
    case 'substring':
      return recentStartOf(latest, now() - SHORT_QUERY_WINDOW_MS, start).map((since) => ({
        text: { ...match, since, newest: SHORT_QUERY_SCAN_LIMIT },
        start: since,
        ...(since > 0 ? { searchedFrom: since } : {}),
      }));
    default: {
      const _exhaustive: never = match;
      return _exhaustive;
    }
  }
};

const checkHot = (input: HotInput, order: HotOrder, now: EpochMillis) =>
  optional(input.cursor, (cursor) => decodeHotCursor(cursor, order, now)).andThen((position) => optional(input.query, checkQuery).map((query) => ({ position, query })));

const checkLatest = (input: LatestInput) => optional(input.cursor, decodeLatestCursor).andThen((after) => optional(input.query, checkQuery).map((query) => ({ after, query })));

/** The first page takes the shared count and its end; a later page keeps the end its cursor carries. */
const countPosts = (counts: SharedCounts, window: HotWindow, position: HotPosition | undefined) =>
  position === undefined ? counts.postsPerThread(window) : counts.postsPerThreadUntil(window, position.until);

/** `ranked` best first. Few are closed, so the best are read alone and the rest only when too few of them are open; a filter may match any of them. */
const openAmong = (hot: HotRepository, ranked: readonly HotCandidate[], filter: HotFilter, wanted: number): ResultAsync<readonly HotRow[], StorageUnavailableError> => {
  const isNarrowed = filter.board !== undefined || filter.title !== undefined;
  const head = isNarrowed ? ranked.length : wanted * 2;
  return hot
    .open(ranked.slice(0, head), filter)
    .andThen((rows) => (rows.length >= wanted || ranked.length <= head ? okAsync(rows) : hot.open(ranked.slice(head), filter).map((rest) => [...rows, ...rest])));
};

const hotFilter = ({ board }: HotInput, query: string | undefined): HotFilter => ({
  ...(board === undefined ? {} : { board }),
  ...(query === undefined ? {} : { title: textMatchOf(query) }),
});

const readHot = (deps: SocialServiceDeps, input: HotInput): ResultAsync<HotThreads, BoardNotFoundError | ReadError> => {
  const limit = input.limit ?? HOT_PAGE.default;
  const order: HotOrder = { sort: input.sort, window: input.window };
  return checkHot(input, order, deps.now())
    .asyncAndThen((checked) => requireBoardIfGiven(deps.boards, input.board).map(() => checked))
    .andThen(({ position, query }) =>
      countPosts(deps.counts, input.window, position).andThen(({ until, counts }) =>
        openAmong(deps.hot, hotCandidates(counts, input.sort, position?.after), hotFilter(input, query), limit + 1).map((rows) => hotPage(rankHot(rows, limit + 1, input.sort), limit, order, until)),
      ),
    )
    .map(({ items, nextCursor }) => ({ threads: items.map((row) => ({ ...row, ratePerDay: ratePerDay(row.count, input.window) })), nextCursor }));
};

const readBoardActivity = ({ activity, counts }: SocialServiceDeps): ResultAsync<readonly BoardActivity[], StorageUnavailableError> =>
  activity.list(BOARD_ACTIVITY_LIMIT).andThen((boards) =>
    counts.threadsPerBoard().map((rows) => {
      const threads = new Map(rows.map((row) => [row.slug, row.threads]));
      return boards.map((board) => ({ board, threadCount: threads.get(board.slug) ?? 0 }));
    }),
  );

/** A walk that stopped goes on with the first post it left. */
const latestPostsOf = ({ rows, stopped }: LatestRows, limit: number, start: EpochMillis | undefined): LatestPosts => {
  const { items, nextCursor } = latestPage(rows, limit, start);
  if (stopped === null) return { posts: items, nextCursor };
  return { posts: items, nextCursor: encodeLatestCursor({ seq: stopped.seq + 1 }), searchedFrom: stopped.createdAt + 1 };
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
      .andThen(({ after, query }) =>
        latestText(deps, query, after?.start).andThen(({ text, start, ...said }) =>
          deps.latest
            .latest(
              {
                ...(input.board === undefined ? {} : { board: input.board }),
                ...(input.trip === undefined ? {} : { trip: input.trip }),
                ...(text === undefined ? {} : { text }),
              },
              after?.seq,
              limit + 1,
              WALKED_POSTS,
            )
            .map((found) => ({ ...said, ...latestPostsOf(found, limit, start) })),
        ),
      );
  },

  hot: (input) => readHot(deps, input),

  boardActivity: () => readBoardActivity(deps),
});
