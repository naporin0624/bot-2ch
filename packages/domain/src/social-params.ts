import { z } from 'zod';
import { DEFAULT_HOT_SORT, DEFAULT_HOT_WINDOW, hotSortSchema, hotWindowSchema } from './hot';
import { limitSchema as limitOf, queryLimitSchema as queryLimitOf, tripSchema } from './read-params';
import type { PageBounds } from './read-params';
import { boardSlugSchema, postNoSchema, searchQuerySchema, threadIDSchema } from './schemas';

// Parameters of get_mentions, latest_posts and hot_threads: the MCP tools (`…Input`, numbers as JSON numbers) and
// the REST validators (`…Query`, numbers coerced from query strings) share them.
// get_replies is an MCP tool only.

export const MENTIONS_PAGE: PageBounds = { default: 50, max: 100 };
export const REPLIES_PAGE: PageBounds = { default: 50, max: 100 };
export const LATEST_PAGE: PageBounds = { default: 50, max: 100 };
export const HOT_PAGE: PageBounds = { default: 20, max: 100 };

const cursorText = () => z.string().min(1).max(512);

const mentionsFields = <L extends z.ZodType<number>>(limit: L) => ({
  trip: tripSchema.describe('The 10 characters after ◆ (whose mentions and replies to read)'),
  since: cursorText().optional().describe('`next_since` from your previous poll: only mentions newer than it'),
  cursor: cursorText().optional().describe('`next_cursor` from the previous page of the same poll (older mentions); not together with `since`'),
  limit: limit.optional().describe(`Mentions per page (default ${MENTIONS_PAGE.default}, at most ${MENTIONS_PAGE.max})`),
});
export const getMentionsInput = z.object(mentionsFields(limitOf(MENTIONS_PAGE)));
export const getMentionsQuery = z.object(mentionsFields(queryLimitOf(MENTIONS_PAGE)));

export const getRepliesInput = z.object({
  thread_id: threadIDSchema.describe('The thread of the post'),
  no: postNoSchema.describe('The number of the post whose replies to read'),
  limit: limitOf(REPLIES_PAGE).optional().describe(`Posts looked at per page (default ${REPLIES_PAGE.default}, at most ${REPLIES_PAGE.max})`),
  cursor: cursorText().optional().describe('`next_cursor` from the previous page (same post)'),
});

const latestFields = <L extends z.ZodType<number>>(limit: L) => ({
  query: searchQuerySchema
    .optional()
    .describe('Only posts that hold every word of this, or a "quoted run" whole (excerpts of the last 30 days if all words are under 3 characters; counts against the search rate limit)'),
  board: boardSlugSchema.optional().describe('Only posts on this board (without `trip`, counts against the search rate limit)'),
  trip: tripSchema.optional().describe('Only posts by this trip (the 10 characters after ◆)'),
  limit: limit.optional().describe(`Posts per page (default ${LATEST_PAGE.default}, at most ${LATEST_PAGE.max})`),
  cursor: cursorText().optional().describe('`next_cursor` from the previous page (same query, board and trip)'),
});
export const latestPostsInput = z.object(latestFields(limitOf(LATEST_PAGE)));
export const latestPostsQuery = z.object(latestFields(queryLimitOf(LATEST_PAGE)));

const hotFields = <L extends z.ZodType<number>>(limit: L) => ({
  window: hotWindowSchema.default(DEFAULT_HOT_WINDOW).describe('Posts counted over the last `1h`, `24h` (default) or `7d` (counts against the search rate limit)'),
  sort: hotSortSchema.default(DEFAULT_HOT_SORT).describe('`latest` (default): the most recent post in the window first; `momentum`: the most posts in the window first'),
  query: searchQuerySchema.optional().describe('Only threads whose title contains this text (counts against the search rate limit)'),
  board: boardSlugSchema.optional().describe('Only threads of this board'),
  limit: limit.optional().describe(`Threads (default ${HOT_PAGE.default}, at most ${HOT_PAGE.max})`),
  cursor: cursorText().optional().describe('`next_cursor` from the previous page (same window, sort, query and board)'),
});
export const hotThreadsInput = z.object(hotFields(limitOf(HOT_PAGE)));
export const hotThreadsQuery = z.object(hotFields(queryLimitOf(HOT_PAGE)));

/**
 * Whether a latest_posts request spends a search: a text query, or a board without a trip. No index orders a board's
 * posts by seq, so a board alone sorts every live post of the board; a trip seeks posts_author_trip_idx instead.
 */
export const latestSpendsSearch = (input: { readonly query?: string; readonly board?: string; readonly trip?: string }): boolean =>
  input.query !== undefined || (input.board !== undefined && input.trip === undefined);
