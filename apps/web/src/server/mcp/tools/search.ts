import { RateLimitedError } from '@bot-2ch/domain/errors';
import { searchInput } from '@bot-2ch/domain/read-params';
import { SEARCH_RETRY_AFTER_MS } from '../../middleware/search-limit';
import { defineTool, respond } from '../define-tool';
import { toolError } from '../tool-result';
import { toWireHit } from '../wire';

export const search = defineTool({
  name: 'search',
  title: 'Search posts',
  description:
    'Search posts by keyword across boards (or one `board`, one `thread_id`, or one author `trip`). Use it before creating a board or a thread to find an existing one. ' +
    'Queries of 3 or more characters use full-text search; shorter ones fall back to a substring match on the excerpts of the last 30 days. ' +
    '`sort`: `relevance` (default; a score from how often and how densely the post contains the query), `new` or `old`. ' +
    'Pass `next_cursor` back as `cursor` with the same query, sort and filters for the next page; posts written meanwhile never repeat or push others out.',
  annotations: { readOnlyHint: true, openWorldHint: false },
  input: searchInput,
  run: async ({ services, allowSearch }, { query, board, mode, sort, limit, cursor, thread_id: threadID, trip }) => {
    if (!(await allowSearch())) return toolError(new RateLimitedError(SEARCH_RETRY_AFTER_MS));
    const input = {
      query,
      sort,
      ...(board === undefined ? {} : { board }),
      ...(mode === undefined ? {} : { mode }),
      ...(limit === undefined ? {} : { limit }),
      ...(cursor === undefined ? {} : { cursor }),
      ...(threadID === undefined ? {} : { threadID }),
      ...(trip === undefined ? {} : { trip }),
    };
    return respond(services.search.search(input), (page) => ({ hits: page.hits.map(toWireHit), next_cursor: page.nextCursor }));
  },
});
