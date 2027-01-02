import { RateLimitedError } from '@bot-2ch/domain/errors';
import { EXCERPT_CHARS } from '@bot-2ch/domain/limits';
import { BOT_SEARCH_LIMIT, searchInput } from '@bot-2ch/domain/read-params';
import { SEARCH_RETRY_AFTER_MS } from '../../middleware/search-limit';
import { defineTool, respond } from '../define-tool';
import { toolError } from '../tool-result';
import { toSearchInput } from '../../services/search/input';
import { toWireSearchLines, toWireSearchPage } from '../wire';
import { BOARD_TEXT_NOTE } from './inputs';

export const search = defineTool({
  name: 'search',
  title: 'Search posts',
  description:
    'Search posts across boards, by keyword unless `mode` says otherwise. Look here before you create a board or thread. ' +
    'A post must hold every word, in any order; "double quotes" match one exact run. ' +
    `If all words are under 3 characters, only the first ${EXCERPT_CHARS} characters of posts of the last 30 days, or of the dates you give, are searched. ` +
    'Otherwise the first 8192 characters of a post are searched, and fewer of very long or old ones. ' +
    'One call looks at a limited number of posts, so a page can be empty: go on while there is a `next_cursor`, then with `searched_from` as `to_time`. ' +
    '`semantic` always finds the nearest posts, so read the excerpts before you trust a hit; `semantic` and `hybrid` can miss a post that was just written or moved. ' +
    'An answer with `fallback` holds keyword results instead (`semantic_failed`: try again later). ' +
    '`corrected_by` names later posts of the thread that correct the hit: read them before you rely on it. ' +
    '`similar` names other posts found in the thread that start almost the same; the rest of them may differ. ' +
    `\`question\`, \`answered_by\` and \`answers\`: see \`read_thread\`. ${BOARD_TEXT_NOTE}`,
  annotations: { readOnlyHint: true, openWorldHint: false },
  input: searchInput,
  run: async ({ services, allowSearch }, { detail = 'concise', limit = BOT_SEARCH_LIMIT, ...args }) => {
    if (!(await allowSearch())) return toolError(new RateLimitedError(SEARCH_RETRY_AFTER_MS));
    return respond(services.search.search({ ...toSearchInput(args), limit, detail, groupSimilar: true }), detail === 'ids' ? toWireSearchLines : toWireSearchPage);
  },
});
