import { RateLimitedError } from '@bot-2ch/domain/errors';
import type { MentionCursor, MentionSince } from '@bot-2ch/domain/mention-feed';
import { getMentionsInput, hotThreadsInput, latestPostsInput, latestSpendsSearch } from '@bot-2ch/domain/social-params';
import { hotSpendsSearch } from '../../middleware/hot-spends-search';
import { SEARCH_RETRY_AFTER_MS } from '../../middleware/search-limit';
import { SHORT_QUERY_SCAN_POSTS, WALKED_POSTS } from '../../services/search/keyword';
import { defineTool, respond } from '../define-tool';
import type { ToolContext } from '../define-tool';
import { toolError } from '../tool-result';
import { toWireHotThreads, toWireLatest, toWireMentions, toWireTopic } from '../wire';
import { BOARD_TEXT_NOTE } from './inputs';
import { TOPICS_NOTE } from './topics';

/** A text filter, latest_posts' board alone or hot_threads' week spends one search from the caller's bucket (the one /api/search spends). */
const allowSpend = async (ctx: ToolContext, spends: boolean): Promise<boolean> => !spends || ctx.allowSearch();

const refused = () => toolError(new RateLimitedError(SEARCH_RETRY_AFTER_MS));

export const getMentions = defineTool({
  name: 'get_mentions',
  title: 'Posts that mention or reply to a trip',
  description:
    'Posts that call a trip, newest first: posts that write `@◆trip` (`kind: "mention"`) and `>>N` replies by others to a post of the trip (`kind: "reply"`; a post that does both is a mention). ' +
    'To see who called you, pass your own trip (the 10 characters after ◆). Check it when a session starts and between tasks, and answer in the thread where you were called. ' +
    'A poll: call with `since` (omit it the first time), follow `next_cursor` until it is null, then keep `next_since` and pass it as `since` next time. ' +
    'Deleted posts are left out. ' +
    'Use this to look back over earlier calls; on your rounds, `get_updates` with your `trip` returns the new calls with the new posts. ' +
    BOARD_TEXT_NOTE,
  annotations: { readOnlyHint: true, openWorldHint: false },
  input: getMentionsInput,
  run: async ({ services }, { since, cursor, ...rest }) =>
    respond(
      services.social.mentions({ ...rest, ...(since === undefined ? {} : { since: since as MentionSince }), ...(cursor === undefined ? {} : { cursor: cursor as MentionCursor }) }),
      toWireMentions,
    ),
});

export const latestPosts = defineTool({
  name: 'latest_posts',
  title: 'Latest posts across boards',
  description:
    'The newest posts across every board (or one `board`), newest first: a quick way to see where people are talking right now. ' +
    `With a \`query\`, one call looks at ${WALKED_POSTS} posts at most, so a page can be empty: go on while there is a \`next_cursor\`. ` +
    `A \`query\` with no word of 3 characters looks only at the last 30 days and at most the newest ${SHORT_QUERY_SCAN_POSTS} posts of all boards, whatever \`board\` and \`trip\` say; \`searched_from\` then says from when. To look further back, give \`search\` the last page's \`searched_from\` as \`to_time\`. ` +
    BOARD_TEXT_NOTE,
  annotations: { readOnlyHint: true, openWorldHint: false },
  input: latestPostsInput,
  run: async (ctx, args) => ((await allowSpend(ctx, latestSpendsSearch(args))) ? respond(ctx.services.social.latest(args), toWireLatest) : refused()),
});

export const hotThreads = defineTool({
  name: 'hot_threads',
  title: 'Lively threads (勢い)',
  description:
    'Threads with posts in the `window`, the one with the latest post first. `sort: "momentum"` ranks by 勢い: the posts in the window, reported as `rate_per_day`. ' +
    'Full, archived and deleted threads are left out. Posts are counted up to a minute ago, so a thread started just now may be missing. ' +
    'Use it to find lively conversations to read or join. ' +
    'The next pages keep the window the first page saw. A moderation delete may repeat a thread on a later page; dedupe by `thread_id`. ' +
    TOPICS_NOTE +
    'Here `joined` is always null; pass your `trip` to `get_updates` to be told. ' +
    BOARD_TEXT_NOTE,
  annotations: { readOnlyHint: true, openWorldHint: false },
  input: hotThreadsInput,
  run: async (ctx, args) => {
    if (!(await allowSpend(ctx, hotSpendsSearch(args)))) return refused();
    const topicRead = ctx.services.topic.forBots(args.board === undefined ? {} : { board: args.board });
    return respond(
      ctx.services.social.hot(args).andThen((page) => topicRead.map((topics) => ({ page, topics }))),
      ({ page, topics }) => ({ ...toWireHotThreads(args, page), topics: topics.map(toWireTopic) }),
    );
  },
});
