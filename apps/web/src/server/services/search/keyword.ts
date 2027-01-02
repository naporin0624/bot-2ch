import { ValidationError } from '@bot-2ch/domain/errors';
import { queryWordsOf } from '@bot-2ch/domain/query-words';
import { MAX_QUERY_CHARS } from '@bot-2ch/domain/schemas';
import type { BoardSlug, EpochMillis } from '@bot-2ch/domain/model';
import { err, ok, okAsync, Result, ResultAsync } from 'neverthrow';
import type {
  BoardRepository,
  FullTextMatch,
  SearchFilter,
  FoundRows,
  PostTextMatch,
  SearchPageQuery,
  SearchRepository,
  SearchRow,
  SemanticIndex,
  StoppedAt,
  SubstringMatch,
  TextMatch,
} from '../../repositories/ports';
import { decodeSearchCursor, encodeSearchCursor } from '@bot-2ch/domain/cursor';
import type { SearchAfter } from '@bot-2ch/domain/cursor';
import type { SearchCursor } from '@bot-2ch/domain/model';
import { RELEVANCE_WINDOW, SEARCH_PAGE } from '@bot-2ch/domain/read-params';
import type { SearchSort } from '@bot-2ch/domain/read-params';
import type { SearchHit, SearchInput, SearchPage, SearchService } from '../types';
import type { StorageUnavailableError } from '@bot-2ch/domain/errors';
import { foldedHit, foldHits } from './fold-hits';

/** The trigram index needs 3 characters; shorter queries scan excerpts instead. */
export const MIN_FULL_TEXT_CHARS = 3;
/** A short query without a date range only scans this recent a window of posts. */
export const SHORT_QUERY_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;
/** The first page of a short query looks at this many posts, the newest of its range (counted before the other filters). */
export const SHORT_QUERY_SCAN_POSTS = 5000;
/** A later page looks at those and the posts written since, up to this many; past it, the start moves up and is reported. */
export const SHORT_QUERY_PAGED_POSTS = 5900;
/** Where the walk by seq ends whatever the start says; the margin is for posts whose time and seq disagree on the order. */
export const SHORT_QUERY_SCAN_LIMIT = 6000;
/** A URL filter reads the text of at most this many posts, the newest that pass everything else. */
export const URL_CHECK_POSTS = 1000;
/**
 * The most posts one page checks, whatever its cursor says. Above URL_CHECK_POSTS, since posts written in the same
 * millisecond as the start, or while `old` is paged, come on top.
 */
export const URL_CHECK_LIMIT = 2000;
/**
 * The posts of the index one full-text call by date looks at, whatever its filters let through. Each costs two rows and
 * the search for the stop a third: 6,000 rows, what a short query reads at most.
 */
export const WALKED_POSTS = 2000;
/** The posts of the index a ranking by relevance looks at: more, since it does not go on by cursor to the older ones. */
export const RANKED_POSTS = 5000;

// The keyword search: FTS5, or LIKE on excerpts for a query too short for it.

export type SearchServiceDeps = {
  readonly boards: BoardRepository;
  readonly search: SearchRepository;
  /** Undefined when the deployment names no index: every search is a keyword one. */
  readonly index: SemanticIndex | undefined;
  readonly now: () => EpochMillis;
};

const queryIssue = (message: string): ValidationError => new ValidationError([{ path: 'query', message }]);

/** Trimmed, 1..MAX_QUERY_CHARS code points. */
export const checkQuery = (raw: string): Result<string, ValidationError> => {
  const query = raw.trim();
  const chars = Array.from(query).length;
  if (chars === 0) return err(queryIssue('query is empty'));
  if (chars > MAX_QUERY_CHARS) return err(queryIssue(`query is longer than ${MAX_QUERY_CHARS} characters`));
  return ok(query);
};

/** A LIKE pattern matching the query anywhere, with \ % _ escaped (ESCAPE '\'). */
export const toLikePattern = (query: string): string => `%${query.replaceAll(/[\\%_]/g, (char) => `\\${char}`)}%`;

const isFullText = (word: string): boolean => Array.from(word).length >= MIN_FULL_TEXT_CHARS;

/** A checked query on titles → itself for the trigram index (≥ 3 characters), or the LIKE pattern of a shorter one. */
export const textMatchOf = (query: string): TextMatch => (isFullText(query) ? { kind: 'fullText', needle: query } : { kind: 'substring', pattern: toLikePattern(query) });

/** A checked query on posts → its words: by the index when one is long enough for it, else by the excerpts. */
export const postTextMatchOf = (query: string): PostTextMatch => {
  const words = queryWordsOf(query);
  return words.some(isFullText) ? { kind: 'fullText', words } : { kind: 'substring', words, patterns: words.map(toLikePattern) };
};

export const requireBoardIfGiven = (deps: SearchServiceDeps, board: BoardSlug | undefined) => (board === undefined ? okAsync(undefined) : deps.boards.require(board).map(() => undefined));

const readAfter = (cursor: SearchCursor | undefined, sort: SearchSort): Result<SearchAfter | undefined, ValidationError> => (cursor === undefined ? ok(undefined) : decodeSearchCursor(cursor, sort));

/** The earliest time the caller asked for; a short query without a date range asks for the last 30 days. */
const askedFrom = (deps: SearchServiceDeps, kind: PostTextMatch['kind'], { from, to }: SearchFilter): EpochMillis =>
  Math.max(0, kind === 'substring' && from === undefined && to === undefined ? deps.now() - SHORT_QUERY_WINDOW_MS : (from ?? 0));

export type Found = FoundRows & { readonly start?: EpochMillis };
type Read = { readonly deps: SearchServiceDeps; readonly filter: SearchFilter; readonly page: SearchPageQuery; readonly asked: EpochMillis };

type FirstCheck = { readonly from: EpochMillis; readonly checked: number };

/** Where a URL filter starts to read whole texts. When too few posts pass the rest to need a start, it reads them all. */
const firstCheck = ({ deps, filter, page, asked }: Read, match: FullTextMatch, walked: number): ResultAsync<FirstCheck, StorageUnavailableError> =>
  deps.search.fullTextStart(match, { ...filter, from: asked }, URL_CHECK_POSTS, walked).map((start) => (start === null ? { from: asked, checked: walked } : { from: start, checked: page.checked }));

/** A cursor keeps where its first page started. Without one only a URL filter needs a start, and not in a thread: that holds at most 1000 posts. */
const runFullText = (read: Read, match: FullTextMatch): ResultAsync<Found, StorageUnavailableError> => {
  const { deps, filter, asked } = read;
  const walked = read.page.sort === 'relevance' ? RANKED_POSTS : WALKED_POSTS;
  const page = { ...read.page, walked };
  const kept = page.after?.start;
  if (kept === undefined && filter.url === undefined) return deps.search.fullText(match, filter, page);
  const isKnown = kept !== undefined || filter.threadID !== undefined;
  const first = isKnown ? okAsync({ from: Math.max(asked, kept ?? asked), checked: page.checked }) : firstCheck(read, match, walked);
  return first.andThen(({ from, checked }) => deps.search.fullText(match, { ...filter, from }, { ...page, checked }).map((found) => ({ ...found, start: from })));
};

type RecentStart = Pick<SearchServiceDeps['search'], 'recentStart' | 'oldest'>;

/** 0 when no post is older than `asked`: a start that leaves nothing out must not say that it did. */
const firstStart = (reader: RecentStart, asked: EpochMillis): ResultAsync<EpochMillis, StorageUnavailableError> => reader.oldest().map((oldest) => (oldest !== null && oldest < asked ? asked : 0));

/** Where a short query without dates starts: `start` is the one its cursor carries, which the caller could have changed. */
export const recentStartOf = (reader: RecentStart, asked: EpochMillis, start: EpochMillis | undefined): ResultAsync<EpochMillis, StorageUnavailableError> =>
  ResultAsync.combine([start === undefined ? firstStart(reader, asked) : okAsync(start), reader.recentStart(start === undefined ? SHORT_QUERY_SCAN_POSTS : SHORT_QUERY_PAGED_POSTS)]).map(
    ([from, at]) => Math.max(from, at ?? 0),
  );

/** A thread holds at most 1000 posts and a date range has the time index; anything else walks the posts by seq. */
const walksBySeq = ({ from, to, threadID }: SearchFilter): boolean => from === undefined && to === undefined && threadID === undefined;

const newestOf = (filter: SearchFilter): Pick<SubstringMatch, 'newest'> => (walksBySeq(filter) ? { newest: SHORT_QUERY_SCAN_LIMIT } : {});

/** Where the posts a short query may read start, before its URL filter. */
const scannedFrom = ({ deps, filter, asked }: Read): ResultAsync<EpochMillis, StorageUnavailableError> =>
  walksBySeq(filter) ? recentStartOf(deps.search, asked, undefined) : deps.search.scanStart({ from: filter.from, to: filter.to }, SHORT_QUERY_SCAN_POSTS).map((at) => at ?? asked);

type ExcerptText = Pick<SubstringMatch, 'words' | 'patterns'>;

/** Where a later page starts, from the `start` of its cursor, which the caller could have changed. */
const laterStart = ({ deps, filter, asked }: Read, start: EpochMillis): ResultAsync<EpochMillis, StorageUnavailableError> => {
  if (walksBySeq(filter)) return recentStartOf(deps.search, asked, start);
  if (filter.threadID !== undefined) return okAsync(start);
  return deps.search.scanStart({ from: filter.from, to: filter.to }, SHORT_QUERY_PAGED_POSTS).map((at) => Math.max(asked, start, at ?? 0));
};

const shortQueryStart = (read: Read, text: ExcerptText): ResultAsync<EpochMillis, StorageUnavailableError> => {
  const { deps, filter, page, asked } = read;
  if (page.after?.start !== undefined) return laterStart(read, page.after.start);
  if (filter.threadID !== undefined) return firstStart(deps.search, asked);
  const scanned = scannedFrom(read);
  if (filter.url === undefined) return scanned;
  return scanned.andThen((since) => deps.search.substringStart({ ...text, since, ...newestOf(filter) }, filter, URL_CHECK_POSTS).map((at) => at ?? since));
};

const runSubstring = (read: Read, text: ExcerptText): ResultAsync<Found, StorageUnavailableError> =>
  shortQueryStart(read, text).andThen((since) => read.deps.search.substring({ ...text, since, ...newestOf(read.filter) }, read.filter, read.page).map((found) => ({ ...found, start: since })));

const run = (read: Read, match: PostTextMatch): ResultAsync<Found, StorageUnavailableError> => {
  switch (match.kind) {
    case 'fullText':
      return runFullText(read, { words: match.words });
    case 'substring':
      return runSubstring(read, { words: match.words, patterns: match.patterns });
    default: {
      const _exhaustive: never = match;
      return _exhaustive;
    }
  }
};

export const filterOf = ({ board, excludeBoards, threadID, trip, excludeTrips, authorName, from, to, hasAttachment, url }: SearchInput): SearchFilter => ({
  board,
  excludeBoards,
  threadID,
  trip,
  excludeTrips,
  authorName,
  from,
  to,
  hasAttachment,
  url,
});

export const toHit = ({ seq: _seq, ceiling: _ceiling, ...hit }: SearchRow): SearchHit => hit;

/** Just before the first post left, so that the next page starts with it. */
const beforeLeft = (seq: number, sort: 'new' | 'old'): number => (sort === 'new' ? seq + 1 : seq - 1);

/** A ranking looked at nothing written up to the time of the post it stopped at. */
const rankedFrom = ({ stopped }: Found, sort: SearchSort): EpochMillis | undefined => (sort === 'relevance' && stopped !== null ? stopped.createdAt + 1 : undefined);

/** The later pages of a ranking keep to where it stopped, or a delete would let them look further than the first. */
const keptStop = ({ stopped }: Found, sort: SearchSort): { readonly stopped?: StoppedAt } => (sort === 'relevance' && stopped !== null ? { stopped } : {});

/** `rows` holds up to limit + 1 hits: the extra one only says that another page follows. So does a post left unread. */
const nextCursorOf = (found: Found, limit: number, sort: SearchSort): SearchCursor | null => {
  const { rows, unchecked, stopped, start } = found;
  const last = rows.length > limit ? rows[limit - 1] : undefined;
  if (last !== undefined) return encodeSearchCursor(sort, { ...last, start, ...keptStop(found, sort) });
  // A URL left unchecked lies within the walk, before the place where that stopped.
  const left = unchecked ?? stopped;
  if (left === null || sort === 'relevance') return null;
  return encodeSearchCursor(sort, { score: 0, seq: beforeLeft(left.seq, sort), ceiling: 0, start });
};

const withKeptStop = (found: Found, after: SearchAfter | undefined): Found => (after?.kind === 'score' && after.stopped !== undefined ? { ...found, stopped: after.stopped } : found);

/** A walk also stops at posts its margin reaches outside the range; with only those left, everything was looked at. */
const withinRange = ({ stopped, ...found }: Found, sort: SearchSort, { from = 0, to = Infinity }: SearchFilter): Found => {
  const isLeft = stopped !== null && (sort === 'old' ? stopped.createdAt < to : stopped.createdAt >= Math.max(from, found.start ?? 0));
  return { ...found, stopped: isLeft ? stopped : null };
};

type Searched = Pick<SearchPage, 'searchedFrom' | 'searchedTo'>;

/** What a page that stopped looked at: `new` down to a time, `old` up to one. */
const stoppedPart = ({ stopped, unchecked }: Found, sort: SearchSort): Searched => {
  if (stopped === null || unchecked !== null) return {};
  return sort === 'old' ? { searchedTo: stopped.createdAt } : { searchedFrom: stopped.createdAt + 1 };
};

/** relevance does not page on to the posts it left, so it searched only from after the latest of them. */
export const searchedFromOf = (found: Found, sort: SearchSort, asked: EpochMillis): EpochMillis => {
  const start = rankedFrom(found, sort) ?? found.start ?? asked;
  return sort === 'relevance' && found.unchecked !== null ? Math.max(found.unchecked.createdAt + 1, start) : start;
};

/** Folds only the rows of this page: the extra one belongs to the next, and so may others like them. */
const hitsOf = ({ rows }: Found, limit: number, input: SearchInput): readonly SearchHit[] =>
  foldHits(
    rows.slice(0, limit).map((row) => ({ hit: toHit(row) })),
    input,
  ).map(foldedHit);

const searchPageOf = (found: Found, input: SearchInput, asked: EpochMillis): SearchPage => {
  const { sort, limit = SEARCH_PAGE.default } = input;
  const searchedFrom = searchedFromOf(found, sort, asked);
  return {
    hits: hitsOf(found, limit, input),
    nextCursor: nextCursorOf(found, limit, sort),
    ...(searchedFrom > asked ? { searchedFrom } : {}),
    ...stoppedPart(found, sort),
  };
};

type KeywordPage = Pick<SearchPageQuery, 'sort' | 'after' | 'limit'>;

/** The keyword hits of a checked query, and the time the caller asked to search from: what starts later than that has to say so. */
export const findKeyword = (
  deps: SearchServiceDeps,
  query: string,
  filter: SearchFilter,
  page: KeywordPage,
): { readonly asked: EpochMillis; readonly found: ResultAsync<Found, StorageUnavailableError> } => {
  const match = postTextMatchOf(query);
  const window = filter.url === undefined ? RELEVANCE_WINDOW : URL_CHECK_LIMIT;
  const read = { deps, filter, page: { ...page, window, checked: URL_CHECK_LIMIT }, asked: askedFrom(deps, match.kind, filter) };
  return { asked: filter.from ?? 0, found: run(read, match).map((rows) => withinRange(withKeptStop(rows, page.after), page.sort, filter)) };
};

export type SearchResult = ReturnType<SearchService['search']>;

export const searchKeyword = (deps: SearchServiceDeps, input: SearchInput): SearchResult => {
  const { sort, limit = SEARCH_PAGE.default } = input;
  return Result.combine([checkQuery(input.query), readAfter(input.cursor, sort)])
    .asyncAndThen(([checked, after]) => requireBoardIfGiven(deps, input.board).map(() => ({ checked, after })))
    .andThen(({ checked, after }) => {
      const { asked, found } = findKeyword(deps, checked, filterOf(input), { sort, after, limit: limit + 1 });
      return found.map((rows) => searchPageOf(rows, input, asked));
    });
};
