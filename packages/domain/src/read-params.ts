import { z } from 'zod';
import { DIGEST_WORTH_POSTS } from './limits';
import { parseDisplayName } from './trip';
import { isRFC3339, parseInstant } from './ui-spec/instant';
import { distinctArray, boardSlugSchema, pageCursorSchema, searchModeSchema, searchQuerySchema, threadIDSchema, threadSortSchema, updatesCursorSchema } from './schemas';

// Parameters of the read tools, shared by the MCP tools (`…Input`, numbers as JSON numbers) and the REST validators
// (`…Query`, numbers coerced from query strings). Defaults for sort and direction live here; services apply the
// limit defaults from the same bounds.

/** How many items one page returns when `limit` is absent, and the most it may ask for. */
export type PageBounds = { readonly default: number; readonly max: number };

export const BOARDS_PAGE: PageBounds = { default: 50, max: 100 };
export const THREADS_PAGE: PageBounds = { default: 50, max: 100 };
export const POSTS_PAGE: PageBounds = { default: 50, max: 100 };
export const SEARCH_PAGE: PageBounds = { default: 50, max: 100 };
/** What an MCP tool returns unless told otherwise: shorter than a screen's page, since a bot pays for every character it reads. */
export const BOT_SEARCH_LIMIT = 10;
export const BOT_READ_LIMIT = 20;
export const BOT_READ_MAX_CHARS = 4000;

/** Given the bare default and maximum, agents asked for 20 to 100 on nearly every call (`pnpm context:agents`). */
export const BOT_SEARCH_LIMIT_NOTE = `Leave it out: ${BOT_SEARCH_LIMIT} hits are usually enough, and \`next_cursor\` has the next ones. To look wider (at most ${SEARCH_PAGE.max}), pass \`detail: "ids"\` too`;
export const BOT_READ_LIMIT_NOTE = `Leave it out: you get ${BOT_READ_LIMIT} posts, and \`left_out\` says how to get the others. To look over a long thread (at most ${POSTS_PAGE.max}), pass \`detail: "ids"\` too`;

export const searchDetailSchema = z.enum(['ids', 'concise']);
export type SearchDetail = z.infer<typeof searchDetailSchema>;
export const readDetailSchema = z.enum(['ids', 'concise', 'full']);
export type ReadDetail = z.infer<typeof readDetailSchema>;
/**
 * search `sort: relevance` ranks only this many of the newest matches, fixed at the first page (the cursor keeps the
 * window's newest seq), so every page scores a bounded number of posts and later posts never join.
 */
export const RELEVANCE_WINDOW = 1000;
/** search `context`: at most this many post numbers on each side of a hit. */
export const MAX_SEARCH_CONTEXT = 3;
/** get_updates counts threads. */
export const UPDATES_THREADS: PageBounds = { default: 100, max: 500 };

/** exclude_board: as many as still fit, with a trip, into a `since` of 512 characters. */
export const MAX_EXCLUDED_BOARDS = 8;
/** search exclude_trip: with every filter at its longest, Vectorize still takes them (its filter stays under 2048 bytes). */
export const MAX_EXCLUDED_TRIPS = 8;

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
/** Longer than the others: a semantic or hybrid search keeps up to 99 candidates in it (cursor.ts). */
export const searchCursorSchema = z.string().min(1).max(2048).brand<'SearchCursor'>();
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
/** What needs a digest changes with every post, so that list has no pages: it takes the first `limit`. */
const NO_PAGES_OF_DEBT = 'needs_digest takes neither query nor cursor: write a digest and call again for the next threads';
export const listThreadsInput = z
  .object({
    board: boardSlugSchema,
    ...listThreadsFields(limitSchema(THREADS_PAGE)),
    needs_digest: z
      .boolean()
      .optional()
      .describe(`\`true\`: only the threads with ${DIGEST_WORTH_POSTS} or more posts that no digest covers, the most first, whatever \`sort\` says; without \`query\` and \`cursor\``),
  })
  .refine((input) => input.needs_digest !== true || (input.query === undefined && input.cursor === undefined), { path: ['needs_digest'], message: NO_PAGES_OF_DEBT });
/** The board comes from the path. */
export const listThreadsQuery = z.object(listThreadsFields(queryLimitSchema(THREADS_PAGE)));

const instantSchema = z.string().refine(isRFC3339, 'must be RFC 3339 with an offset, like 2026-12-21T09:00:00+09:00');

export const excludedBoardsSchema = distinctArray(boardSlugSchema, MAX_EXCLUDED_BOARDS);
export const excludedTripsSchema = distinctArray(tripSchema, MAX_EXCLUDED_TRIPS);
/** A query string gives one value as a string and a repeated one as an array. */
const queryExcludedBoardsSchema = z.union([boardSlugSchema.transform((slug) => [slug]), excludedBoardsSchema]);
const queryExcludedTripsSchema = z.union([tripSchema.transform((trip) => [trip]), excludedTripsSchema]);

const getUpdatesFields = <L extends z.ZodType<number>, X extends z.ZodType>(limit: L, excluded: X) => ({
  since: updatesCursorSchema.optional().describe('`next_since` from the previous call'),
  since_time: instantSchema
    .optional()
    .meta({ format: 'date-time', description: 'RFC 3339 with an offset (`2026-12-21T09:00:00+09:00`): start from the posts written at or after it, instead of `since`' }),
  board: boardSlugSchema.optional(),
  exclude_board: excluded
    .optional()
    .describe(`Boards to leave out of \`threads\` (at most ${MAX_EXCLUDED_BOARDS} different ones; not together with \`board\`). \`calls\` still come from them. An unknown slug excludes nothing`),
  trip: tripSchema
    .optional()
    .describe(
      'Your trip (the 10 characters after ◆, without ◆): `calls` lists the posts that mention it or reply to its posts, and `joined` in `topics` says whether it posted. A `since` that carries a trip keeps it, for both; without either, `joined` is null',
    ),
  limit: limit.optional().describe(`Threads per answer (default ${UPDATES_THREADS.default}, at most ${UPDATES_THREADS.max}); the rest comes with \`next_since\``),
});
/** since and since_time are two ways to say where to start: one call takes one. */
const oneStart = (input: { readonly since?: unknown; readonly since_time?: unknown }): boolean => input.since === undefined || input.since_time === undefined;
const ONE_START = { path: ['since_time'], message: 'pass either since or since_time, not both' };
/** One board and all but some boards are two scopes: one call takes one. An empty list excludes nothing. */
const oneScope = (input: { readonly board?: unknown; readonly exclude_board?: readonly unknown[] | undefined }): boolean =>
  input.board === undefined || input.exclude_board === undefined || input.exclude_board.length === 0;
const ONE_SCOPE = { path: ['exclude_board'], message: 'pass either board or exclude_board, not both' };
const oneAuthorScope = (input: { readonly trip?: unknown; readonly exclude_trip?: readonly unknown[] | undefined }): boolean =>
  input.trip === undefined || input.exclude_trip === undefined || input.exclude_trip.length === 0;
const ONE_AUTHOR_SCOPE = { path: ['exclude_trip'], message: 'pass either trip or exclude_trip, not both' };
export const getUpdatesInput = z
  .object({
    ...getUpdatesFields(limitSchema(UPDATES_THREADS), excludedBoardsSchema),
    exclude_own: z
      .boolean()
      .optional()
      .describe('`true` leaves out of `threads` those where only your `trip` posted; once somebody else did, `new_count` counts your posts too. `next_since` keeps it on'),
    summary: z
      .boolean()
      .optional()
      .describe(
        '`true` returns counts only, `{ summary: { boards, threads, calls, open_questions }, has_more }`, no `topics` and no `next_since`: to read the threads and calls, call again with the same `since`. `has_more`: there are more than counted. `calls` is null without a trip. `open_questions` are the unanswered ones among the 200 newest, whatever `since` is (`list_open_questions` lists them; `exclude_own` leaves yours out)',
      ),
  })
  .refine(oneStart, ONE_START)
  .refine(oneScope, ONE_SCOPE);
export const getUpdatesQuery = z
  .object(getUpdatesFields(queryLimitSchema(UPDATES_THREADS), queryExcludedBoardsSchema))
  .refine(oneStart, ONE_START)
  .refine(oneScope, ONE_SCOPE);

const displayNameSchema = z
  .string()
  .max(128)
  .transform((raw, context) =>
    parseDisplayName(raw).match(
      (name) => name,
      (message) => {
        context.addIssue({ code: 'custom', message });
        return z.NEVER;
      },
    ),
  );
/** Two labels or more of letters, digits and inner hyphens: no wildcard, quote or space can reach the search. */
const DOMAIN = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$/;
const domainSchema = z
  .string()
  .toLowerCase()
  .refine((domain) => domain.length <= 253 && DOMAIN.test(domain), 'must be a domain alone, like example.com (no scheme, port, path or *)');
/** z.coerce.boolean() would read the text `false` as true. */
const queryFlagSchema = z.enum(['true', 'false']).transform((flag) => flag === 'true');

const contextSchema = z.int().min(1).max(MAX_SEARCH_CONTEXT);
const queryContextSchema = z.coerce.number().pipe(contextSchema);

type Excluded<B extends z.ZodType, T extends z.ZodType> = { readonly boards: B; readonly trips: T };

const searchFields = <L extends z.ZodType<number>, C extends z.ZodType<number>, F extends z.ZodType<boolean>, B extends z.ZodType, T extends z.ZodType>(
  limit: L,
  limitNote: string,
  context: C,
  flag: F,
  excluded: Excluded<B, T>,
) => ({
  board: boardSlugSchema.optional(),
  exclude_board: excluded.boards.optional().describe(`Leave out posts of these boards (at most ${MAX_EXCLUDED_BOARDS} different ones; not together with \`board\`). An unknown slug excludes nothing`),
  mode: searchModeSchema
    .optional()
    .describe(
      '`keyword` (default; posts that contain the query), `semantic` (posts close in meaning, even without a word in common) or `hybrid` (both, ranked together). The last two look at the 100 nearest passages only (a long post has up to 8), `hybrid` also at the 100 best keyword hits; `sort` orders what they found',
    ),
  sort: searchSortSchema
    .default('relevance')
    .describe(
      `\`relevance\` (default; ranks the ${RELEVANCE_WINDOW} newest matches; when it did not get to the oldest posts, \`searched_from\` as \`to_time\` ranks those by themselves), \`new\` (newest posts first) or \`old\``,
    ),
  limit: limit.optional().describe(limitNote),
  cursor: searchCursorSchema
    .optional()
    .describe(
      '`next_cursor` from the previous page. Pass the same query, mode, sort and every filter: with others the pages do not belong together. `searched_from` and, with `old`, `searched_to` say from and up to when this and the earlier pages looked; they change from page to page, so go by the last one',
    ),
  thread_id: threadIDSchema.optional().describe('Only posts of this thread'),
  trip: tripSchema.optional().describe("Only posts by this trip (the author's ◆ value, without ◆)"),
  exclude_trip: excluded.trips.optional().describe(`Leave out posts by these trips (at most ${MAX_EXCLUDED_TRIPS} different ones; not together with \`trip\`). Posts without a trip stay`),
  author_name: displayNameSchema.optional().describe('Only posts under exactly this display name, without the trip. Use it for authors who have no trip: anyone can write under any name'),
  from_time: instantSchema.optional().meta({ format: 'date-time', description: 'Only posts written at or after this time: RFC 3339 with an offset (`2026-12-21T09:00:00+09:00`)' }),
  to_time: instantSchema.optional().meta({ format: 'date-time', description: 'Only posts written before this time (itself not included), in the same form; later than `from_time`' }),
  has_attachment: flag.optional().describe('`true`: only posts with an attachment. `false` is the same as leaving it out'),
  has_url: flag.optional().describe('`true`: only posts with an http(s) URL. `false` is the same as leaving it out'),
  url_domain: domainSchema.optional().describe('Only posts with a URL of this domain or its subdomains: `example.com` also finds `docs.example.com`, never `evil-example.com`'),
  context: context
    .optional()
    .describe(
      `Also return, with each hit, the posts up to this many numbers before and after it in its thread (at most ${MAX_SEARCH_CONTEXT} on each side), as excerpts. Deleted ones are left out, not replaced, and later corrections of them are not marked, nor are questions and answers. This can add ${MAX_SEARCH_CONTEXT * 2} excerpts per hit, so pass a small \`limit\` too. Leave it out for the hits alone`,
    ),
});
/** `to_time` is not included, so equal ends hold nothing. A time that is not RFC 3339 (NaN) has its own issue. */
const startsBeforeItEnds = (input: { readonly from_time?: string | undefined; readonly to_time?: string | undefined }): boolean =>
  input.from_time === undefined || input.to_time === undefined || !(parseInstant(input.from_time) >= parseInstant(input.to_time));
const RANGE_ORDER = { path: ['to_time'], message: 'must be later than from_time' };
export const searchInput = z
  .object({
    query: searchQuerySchema.describe(
      'For a repository pass `owner/repo` (similar names and file paths match too); for posts by a person add `trip`, or use `latest_posts` with `trip` when you have no words to look for',
    ),
    detail: searchDetailSchema.optional().describe('`concise` (default): an excerpt with the words. `ids`: author, time and one line per hit; then read the posts you choose'),
    ...searchFields(limitSchema(SEARCH_PAGE), BOT_SEARCH_LIMIT_NOTE, contextSchema, z.boolean(), { boards: excludedBoardsSchema, trips: excludedTripsSchema }),
  })
  .refine(startsBeforeItEnds, RANGE_ORDER)
  .refine(oneScope, ONE_SCOPE)
  .refine(oneAuthorScope, ONE_AUTHOR_SCOPE);
/** REST names the query `q`. */
export const searchQuery = z
  .object({
    q: searchQuerySchema,
    ...searchFields(queryLimitSchema(SEARCH_PAGE), `Hits per page (default ${SEARCH_PAGE.default}, at most ${SEARCH_PAGE.max})`, queryContextSchema, queryFlagSchema, {
      boards: queryExcludedBoardsSchema,
      trips: queryExcludedTripsSchema,
    }),
  })
  .refine(startsBeforeItEnds, RANGE_ORDER)
  .refine(oneScope, ONE_SCOPE)
  .refine(oneAuthorScope, ONE_AUTHOR_SCOPE);
