import { ValidationError } from '@bot-2ch/domain/errors';
import { MAX_QUERY_CHARS } from '@bot-2ch/domain/schemas';
import type { BoardSlug, EpochMillis } from '@bot-2ch/domain/model';
import { err, ok, okAsync, Result } from 'neverthrow';
import type { ResultAsync } from 'neverthrow';
import type { BoardRepository, SearchFilter, SearchPageQuery, SearchRepository, SearchRow, TextMatch } from '../../repositories/ports';
import { decodeSearchCursor, encodeSearchCursor } from '@bot-2ch/domain/cursor';
import type { SearchAfter } from '@bot-2ch/domain/cursor';
import type { SearchCursor } from '@bot-2ch/domain/model';
import { SEARCH_PAGE } from '@bot-2ch/domain/read-params';
import type { SearchSort } from '@bot-2ch/domain/read-params';
import type { SearchHit, SearchInput, SearchPage, SearchService } from '../types';
import type { StorageUnavailableError } from '@bot-2ch/domain/errors';

/** The trigram index needs 3 characters; shorter queries scan excerpts instead. */
export const MIN_FULL_TEXT_CHARS = 3;
/** A short query only scans this recent a window of posts. */
export const SHORT_QUERY_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;

export type SearchServiceDeps = {
  readonly boards: BoardRepository;
  readonly search: SearchRepository;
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

/** An FTS5 phrase: the whole query as one string, so operators in it are just text. */
export const toPhrase = (query: string): string => `"${query.replaceAll('"', '""')}"`;

/** A LIKE pattern matching the query anywhere, with \ % _ escaped (ESCAPE '\'). */
export const toLikePattern = (query: string): string => `%${query.replaceAll(/[\\%_]/g, (char) => `\\${char}`)}%`;

/** A checked query → the FTS5 phrase (≥ 3 characters) or the LIKE pattern of a shorter one. */
export const textMatchOf = (query: string): TextMatch =>
  Array.from(query).length >= MIN_FULL_TEXT_CHARS ? { kind: 'fullText', phrase: toPhrase(query) } : { kind: 'substring', pattern: toLikePattern(query) };

const requireBoardIfGiven = (deps: SearchServiceDeps, board: BoardSlug | undefined) => (board === undefined ? okAsync(undefined) : deps.boards.require(board).map(() => undefined));

const filterOf = ({ board, threadID, trip }: SearchInput): SearchFilter => ({
  ...(board === undefined ? {} : { board }),
  ...(threadID === undefined ? {} : { threadID }),
  ...(trip === undefined ? {} : { trip }),
});

const readAfter = (cursor: SearchCursor | undefined, sort: SearchSort): Result<{ readonly after?: SearchAfter }, ValidationError> =>
  cursor === undefined ? ok({}) : decodeSearchCursor(cursor, sort).map((after) => ({ after }));

const run = (deps: SearchServiceDeps, query: string, filter: SearchFilter, page: SearchPageQuery): ResultAsync<readonly SearchRow[], StorageUnavailableError> => {
  const match = textMatchOf(query);
  switch (match.kind) {
    case 'fullText':
      return deps.search.fullText({ phrase: match.phrase, needle: query }, filter, page);
    case 'substring':
      return deps.search.substring({ pattern: match.pattern, needle: query, since: deps.now() - SHORT_QUERY_WINDOW_MS }, filter, page);
    default: {
      const _exhaustive: never = match;
      return _exhaustive;
    }
  }
};

const toHit = ({ seq: _seq, ...hit }: SearchRow): SearchHit => hit;

/** `rows` holds up to limit + 1 hits: the extra one only says that another page follows. */
const searchPageOf = (rows: readonly SearchRow[], limit: number, sort: SearchSort): SearchPage => {
  const kept = rows.slice(0, limit);
  const last = kept.at(-1);
  return { hits: kept.map(toHit), nextCursor: rows.length > limit && last !== undefined ? encodeSearchCursor(sort, last) : null };
};

/** M1 is keyword only: `semantic` and `hybrid` answer with the keyword results until Vectorize lands (M2). */
export const createSearchService = (deps: SearchServiceDeps): SearchService => ({
  search: (input) => {
    const { sort, limit = SEARCH_PAGE.default } = input;
    return Result.combine([checkQuery(input.query), readAfter(input.cursor, sort)])
      .asyncAndThen(([checked, after]) => requireBoardIfGiven(deps, input.board).map(() => ({ checked, after })))
      .andThen(({ checked, after }) => run(deps, checked, filterOf(input), { sort, ...after, limit: limit + 1 }))
      .map((rows) => searchPageOf(rows, limit, sort));
  },
});
