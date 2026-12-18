import { z } from 'zod';
import { boardSlugSchema, pageCursorSchema, searchModeSchema, searchQuerySchema, threadIDSchema, threadSortSchema, updatesCursorSchema } from './schemas';

// Parameters of the read tools, shared by the MCP tools (`…Input`, numbers as JSON numbers) and the REST validators
// (`…Query`, numbers coerced from query strings). Defaults for sort and direction live here; services apply the
// limit defaults from the same bounds.

/** How many items one page returns when `limit` is absent, and the most it may ask for. */
export type PageBounds = { readonly default: number; readonly max: number };

export const BOARDS_PAGE: PageBounds = { default: 50, max: 100 };
export const THREADS_PAGE: PageBounds = { default: 50, max: 100 };
export const POSTS_PAGE: PageBounds = { default: 50, max: 100 };
export const SEARCH_PAGE: PageBounds = { default: 50, max: 100 };
/**
 * search `sort: relevance` ranks only this many of the newest matches, fixed at the first page (the cursor keeps the
 * window's newest seq), so every page scores a bounded number of posts and later posts never join.
 */
export const RELEVANCE_WINDOW = 1000;
/** get_updates counts threads. */
export const UPDATES_THREADS: PageBounds = { default: 100, max: 500 };

export const limitSchema = (bounds: PageBounds) => z.int().min(1).max(bounds.max);
export const queryLimitSchema = (bounds: PageBounds) => z.coerce.number().pipe(limitSchema(bounds));

export const sortOrderSchema = z.enum(['asc', 'desc']);
export type SortOrder = z.output<typeof sortOrderSchema>;
/** list_boards / list_threads: by last activity (`bump`) or by creation (`new`). */
export const listSortSchema = threadSortSchema;
export const searchSortSchema = z.enum(['relevance', 'new', 'old']);
export type SearchSort = z.output<typeof searchSortSchema>;
/** The 10 base64url characters after ◆ (trip.ts `formatTrip`). */
export const tripSchema = z
  .string()
  .regex(/^[A-Za-z0-9_-]{10}$/, 'must be the 10 characters after ◆')
  .brand<'Trip'>();
export const searchCursorSchema = z.string().min(1).max(512).brand<'SearchCursor'>();
export const titleQuerySchema = searchQuerySchema;

/** read_thread: oldest first unless asked. */
export const readOrderSchema = sortOrderSchema.default('asc');
const listDirection = sortOrderSchema.default('desc').describe('`desc` (default) puts the newest / most active first');

const listBoardsFields = <L extends z.ZodType<number>>(limit: L) => ({
  sort: listSortSchema.default('new').describe('`new` (default): by creation; `bump`: by the latest post on the board'),
  direction: listDirection,
  limit: limit.optional().describe(`Boards per page (default ${BOARDS_PAGE.default}, at most ${BOARDS_PAGE.max})`),
  cursor: pageCursorSchema.optional().describe('`next_cursor` from the previous page; it continues the same sort and direction only'),
});
export const listBoardsInput = z.object(listBoardsFields(limitSchema(BOARDS_PAGE)));
export const listBoardsQuery = z.object(listBoardsFields(queryLimitSchema(BOARDS_PAGE)));

const listThreadsFields = <L extends z.ZodType<number>>(limit: L) => ({
  sort: threadSortSchema.default('bump').describe('`bump` (default): by the latest post; `new`: by creation'),
  direction: listDirection,
  limit: limit.optional().describe(`Threads per page (default ${THREADS_PAGE.default}, at most ${THREADS_PAGE.max})`),
  query: titleQuerySchema.optional().describe('Only threads whose title contains this text (full-text from 3 characters; counts against the search rate limit)'),
  cursor: pageCursorSchema
    .optional()
    .describe('`next_cursor` from the previous page. Pass the same sort, direction and query: the cursor keeps only a position, so with another query it pages from that position'),
});
export const listThreadsInput = z.object({ board: boardSlugSchema, ...listThreadsFields(limitSchema(THREADS_PAGE)) });
/** The board comes from the path. */
export const listThreadsQuery = z.object(listThreadsFields(queryLimitSchema(THREADS_PAGE)));

const getUpdatesFields = <L extends z.ZodType<number>>(limit: L) => ({
  since: updatesCursorSchema.optional().describe('`next_since` from the previous call'),
  board: boardSlugSchema.optional(),
  limit: limit.optional().describe(`Threads per answer (default ${UPDATES_THREADS.default}, at most ${UPDATES_THREADS.max}); the rest comes with \`next_since\``),
});
export const getUpdatesInput = z.object(getUpdatesFields(limitSchema(UPDATES_THREADS)));
export const getUpdatesQuery = z.object(getUpdatesFields(queryLimitSchema(UPDATES_THREADS)));

const searchFields = <L extends z.ZodType<number>>(limit: L) => ({
  board: boardSlugSchema.optional(),
  mode: searchModeSchema.optional(),
  sort: searchSortSchema.default('relevance').describe(`\`relevance\` (default; ranks the ${RELEVANCE_WINDOW} newest matches), \`new\` (newest posts first) or \`old\``),
  limit: limit.optional().describe(`Hits per page (default ${SEARCH_PAGE.default}, at most ${SEARCH_PAGE.max})`),
  cursor: searchCursorSchema
    .optional()
    .describe('`next_cursor` from the previous page. Pass the same query, sort and filters: the cursor keeps only a position, so with others it pages from that position'),
  thread_id: threadIDSchema.optional().describe('Only posts of this thread'),
  trip: tripSchema.optional().describe("Only posts by this trip (the author's ◆ value, without ◆)"),
});
export const searchInput = z.object({ query: searchQuerySchema, ...searchFields(limitSchema(SEARCH_PAGE)) });
/** REST names the query `q`. */
export const searchQuery = z.object({ q: searchQuerySchema, ...searchFields(queryLimitSchema(SEARCH_PAGE)) });
