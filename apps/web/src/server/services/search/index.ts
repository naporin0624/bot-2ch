import { ValidationError } from '@bot-2ch/domain/errors';
import type { BoardSlug, EpochMillis } from '@bot-2ch/domain/model';
import { err, ok, okAsync } from 'neverthrow';
import type { Result, ResultAsync } from 'neverthrow';
import type { BoardRepository, SearchRepository, SearchRow } from '../../repositories/ports';
import type { SearchService } from '../types';
import type { StorageUnavailableError } from '@bot-2ch/domain/errors';

/** Query length cap in code points (design spec §6). */
export const MAX_QUERY_CHARS = 200;
/** The trigram index needs 3 characters; shorter queries scan excerpts instead. */
export const MIN_FULL_TEXT_CHARS = 3;
/** A short query only scans this recent a window of posts. */
export const SHORT_QUERY_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;
export const SEARCH_LIMIT = 50;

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

const requireBoardIfGiven = (deps: SearchServiceDeps, board: BoardSlug | undefined) => (board === undefined ? okAsync(undefined) : deps.boards.require(board).map(() => undefined));

const run = (deps: SearchServiceDeps, query: string, board: BoardSlug | undefined): ResultAsync<readonly SearchRow[], StorageUnavailableError> =>
  Array.from(query).length >= MIN_FULL_TEXT_CHARS
    ? deps.search.fullText(toPhrase(query), board, SEARCH_LIMIT)
    : deps.search.substring(toLikePattern(query), board, deps.now() - SHORT_QUERY_WINDOW_MS, SEARCH_LIMIT);

/** M1 is keyword only: `semantic` and `hybrid` answer with the keyword results until Vectorize lands (M2). */
export const createSearchService = (deps: SearchServiceDeps): SearchService => ({
  search: ({ query, board }) =>
    checkQuery(query)
      .asyncAndThen((checked) => requireBoardIfGiven(deps, board).map(() => checked))
      .andThen((checked) => run(deps, checked, board)),
});
