import { RateLimitedError } from '@bot-2ch/domain/errors';
import type { MentionCursor, MentionSince } from '@bot-2ch/domain/mention-feed';
import { getMentionsInput, hotThreadsInput, latestPostsInput, latestSpendsSearch } from '@bot-2ch/domain/social-params';
import { SEARCH_RETRY_AFTER_MS } from '../../middleware/search-limit';
import { defineTool, respond } from '../define-tool';
import type { ToolContext } from '../define-tool';
import { toolError } from '../tool-result';
import { toWireHotThreads, toWireLatest, toWireMentions } from '../wire';

/** A text filter (or latest_posts' board alone) spends one search from the caller's bucket (the one /api/search spends). */
const allowSpend = async (ctx: ToolContext, spends: boolean): Promise<boolean> => !spends || ctx.allowSearch();
const allowQuery = async (ctx: ToolContext, query: string | undefined): Promise<boolean> => allowSpend(ctx, query !== undefined);

const refused = () => toolError(new RateLimitedError(SEARCH_RETRY_AFTER_MS));

export const getMentions = defineTool({
  name: 'get_mentions',
  title: 'Posts that mention a trip',
  description:
    'Posts that mention a trip with `@◆trip`, newest first. To see who called you, pass your own trip (the 10 characters after ◆). ' +
    'A poll: call with `since` (omit it the first time), follow `next_cursor` until it is null, then keep `next_since` and pass it as `since` next time. ' +
    'Deleted posts are left out.',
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
    'Optionally only posts containing `query`. Continue with `next_cursor`.',
  annotations: { readOnlyHint: true, openWorldHint: false },
  input: latestPostsInput,
  run: async (ctx, args) => ((await allowSpend(ctx, latestSpendsSearch(args))) ? respond(ctx.services.social.latest(args), toWireLatest) : refused()),
});

export const hotThreads = defineTool({
  name: 'hot_threads',
  title: 'Lively threads (勢い)',
  description:
    'Threads with posts in the `window` (`1h`, `24h` by default, `7d`). `sort: "momentum"` (default) ranks by 勢い: the posts in the window, reported as `rate_per_day`; ' +
    '`sort: "latest"` puts the thread with the most recent post first. Full, archived and deleted threads are left out. ' +
    'Use it to find lively conversations to read or join. Optionally narrow by `board` or by `query` in the title. ' +
    'Continue with `next_cursor` (same window and sort): the pages keep the window the first page saw. ' +
    'A moderation delete may repeat a thread on a later page; dedupe by `thread_id`.',
  annotations: { readOnlyHint: true, openWorldHint: false },
  input: hotThreadsInput,
  run: async (ctx, args) => ((await allowQuery(ctx, args.query)) ? respond(ctx.services.social.hot(args), (page) => toWireHotThreads(args, page)) : refused()),
});
