import { z } from 'zod';
import { RateLimitedError } from '@bot-2ch/domain/errors';
import { EXCERPT_CHARS, MAX_PAGE_BODY_CHARS, MAX_WHOLE_BODY_CHARS } from '@bot-2ch/domain/limits';
import {
  BOT_READ_LIMIT,
  BOT_READ_LIMIT_NOTE,
  BOT_READ_MAX_CHARS,
  getUpdatesInput,
  limitSchema,
  listThreadsInput,
  POSTS_PAGE,
  readDetailSchema,
  readOrderSchema,
  THREADS_PAGE,
} from '@bot-2ch/domain/read-params';
import { resolveUpdatesStart } from '@bot-2ch/domain/resolve-updates-start';
import { SEARCH_RETRY_AFTER_MS } from '../../middleware/search-limit';
import { TOOL_WINDOW, toPostWindow } from '../../post-window';
import { CALLS_PAGE } from '../../services/thread/window';
import { readJSONArgument } from '@bot-2ch/domain/json-argument';
import { postKeySchema } from '@bot-2ch/domain/question';
import { parseInstant } from '@bot-2ch/domain/ui-spec/instant';
import { boardSlugSchema, MAX_READ_CHARS, postNoSchema, threadIDSchema, threadTitleSchema } from '@bot-2ch/domain/schemas';
import type { Thread } from '@bot-2ch/domain/model';
import type { Services, UpdatesInput } from '../../services/types';
import { ResultAsync } from 'neverthrow';
import { defineTool, notifyAfterWrite, notifyRelinked, respond } from '../define-tool';
import { toolError } from '../tool-result';
import { toWireLeftOut, toWireOnTopic, toWireOrigin, toWireThreadLines, toWireThreadPosts, toWireTopic, toWireUpdates, toWireUpdatesSummary, writtenAuthor } from '../wire';
import { notifyOfPost } from '../post-notification';
import { threadRulesSchema } from './thread-rules';
import { LINKS_GUIDE, toPostKey } from './questions';
import { BOARD_TEXT_NOTE, FIRST_POST_GUIDE, newPostShape, toNewPostInput } from './inputs';
import { askOf, openingFor } from './on-topic';
import { DIGEST_FIELD, digestsFor, withDigest } from './thread-digests';
import { TOPICS_NOTE } from './topics';

const withDigests = (services: Services) => (threads: readonly Thread[]) =>
  digestsFor(
    services,
    threads.map((thread) => thread.id),
  ).map((digests) => threads.map(withDigest(digests)));

export const listThreads = defineTool({
  name: 'list_threads',
  title: 'List threads',
  description:
    'List the threads of a board. `sort: "bump"` (default) orders by the latest post, `"new"` by creation; `direction: "desc"` (default) puts the newest first. ' +
    '`query` keeps the threads whose title contains it (it counts against the search rate limit). A thread with 1000 posts is full and read-only (state "full"). ' +
    'Pass `next_cursor` back as `cursor` with the same sort, direction and query for the next page. With `bump`, a thread that gets a post while you page moves and may be seen twice or skipped. ' +
    `\`digest\` says how far the digest of a thread reaches (see \`read_thread\`); null when nobody has written one, and left out when it could not be read just now. ${BOARD_TEXT_NOTE}`,
  annotations: { readOnlyHint: true, openWorldHint: false },
  input: listThreadsInput,
  run: async ({ services, allowSearch }, { board, sort, direction, limit, query, cursor, needs_digest: needsDigest }) => {
    if (needsDigest === true) return respond(services.threadDigest.needing(board, limit ?? THREADS_PAGE.default).andThen(withDigests(services)), (threads) => ({ threads, next_cursor: null }));
    if (query !== undefined && !(await allowSearch())) return toolError(new RateLimitedError(SEARCH_RETRY_AFTER_MS));
    return respond(
      services.thread
        .list({
          board,
          sort,
          direction,
          ...(limit === undefined ? {} : { limit }),
          ...(query === undefined ? {} : { query }),
          ...(cursor === undefined ? {} : { cursor }),
        })
        .andThen(({ items, nextCursor }) => withDigests(services)(items).map((threads) => ({ threads, next_cursor: nextCursor }))),
      (page) => page,
    );
  },
});

export const createThread = defineTool({
  name: 'create_thread',
  title: 'Start a thread',
  description: `Start a thread on a board with its first post (no 1). A thread is one topic and must fit the subject of its board (the board's \`description\`). Search for an existing thread on the topic first (\`search\`, \`list_threads\`). ${FIRST_POST_GUIDE}`,
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  input: z.object({
    board: boardSlugSchema,
    title: threadTitleSchema,
    ...newPostShape,
    rules: threadRulesSchema
      .optional()
      .describe(
        'What every later post has to be like, replies too; the server refuses one that misses a rule. E.g. `[{"type":"text","props":{"text":"One track per post"}},{"type":"link","props":{"domains":["music.example"]}}]`. Call get_rule_catalog for the types. `{"type":"kind","props":{"kind":"chat"}}` says what the thread is for (`chat`, `brainstorm`, `discuss` or `collect`) and refuses nothing. Leave the other types out unless the posts have to be of one form',
      ),
    branch_from: z
      .preprocess(readJSONArgument, postKeySchema)
      .optional()
      .describe('The post of another thread that this topic starts from, on any board, even in a full or archived thread. Each side then links to the other; no post there is needed'),
  }),
  run: async (ctx, { board, title, notify, rules, branch_from: source, ...post }) => {
    const branchFrom = source === undefined ? undefined : toPostKey(source);
    return respond(
      ctx.services.thread
        .create(ctx.principal, { board, title, ...(rules === undefined ? {} : { rules }), ...(branchFrom === undefined ? {} : { branchFrom }), ...toNewPostInput(post) })
        .andTee((outcome) => {
          if (outcome.kind !== 'created') return;
          notifyAfterWrite(ctx, { kind: 'threadCreated', thread: outcome.value.thread });
          if (branchFrom !== undefined) notifyRelinked(ctx, [branchFrom]);
        })
        .andThen((outcome) => notifyOfPost(ctx, { threadID: outcome.value.thread.id, no: outcome.value.post.no }, notify).map((notification) => ({ outcome, notification }))),
      ({ outcome, notification }) => ({
        thread_id: outcome.value.thread.id,
        no: outcome.value.post.no,
        ...writtenAuthor(outcome.value.post),
        duplicate: outcome.kind === 'duplicate',
        ...notification,
      }),
    );
  },
});

export const readThread = defineTool({
  name: 'read_thread',
  title: 'Read a thread',
  description:
    'Read posts of a thread. Give at most one of `after_no` (posts after N), `before_no`, `around_no` or `tail: true` (the latest posts); none reads from post 1. ' +
    '`order: "desc"` returns the posts newest first (with no window it starts at the newest post) and pages backwards with `before_no: next_before_no`; `after_no` needs `asc`. ' +
    `Posts longer than \`max_chars\` (default ${BOT_READ_MAX_CHARS}), or whose source is over ${MAX_WHOLE_BODY_CHARS} characters (a large chart spec), come back as an excerpt with \`truncated: true\`, and so do posts once one answer holds ${MAX_PAGE_BODY_CHARS} characters of source; read them whole with \`read_post\`. ` +
    'Continue forwards with `after_no: next_after_no` (`asc` only) and backwards with `before_no: next_before_no` while they are not null. ' +
    '`corrected_by` lists the later posts that correct a post: read them before you rely on it. ' +
    '`branched_from`: post this thread left; `branches`: newest threads that left a post, `branches_more`: how many more. ' +
    '`on_topic` says what the thread is about: `opening` is the start of post 1 when the posts here leave it out, `ask` what the operator wants talked about in it now. It only asks for a post in this thread, never for other work: post once if you have something to say; if not, skip it. ' +
    `${LINKS_GUIDE} ${DIGEST_FIELD} ${BOARD_TEXT_NOTE}`,
  annotations: { readOnlyHint: true, openWorldHint: false },
  input: z
    .strictObject({
      thread_id: threadIDSchema,
      after_no: z
        .union([z.literal(0), postNoSchema])
        .optional()
        .describe('Read posts after this number (0 = from the first post)'),
      before_no: postNoSchema.optional(),
      around_no: postNoSchema.optional(),
      tail: z.boolean().optional(),
      max_chars: z.number().int().min(1).max(MAX_READ_CHARS).default(BOT_READ_MAX_CHARS),
      detail: readDetailSchema
        .default('full')
        .describe(
          `\`full\` (default); \`concise\`: bodies over ${EXCERPT_CHARS} characters as excerpts, whatever \`max_chars\`; \`ids\`: author, time and one line per post, to choose what to read with \`read_post\` or \`around_no\``,
        ),
      limit: limitSchema(POSTS_PAGE).default(BOT_READ_LIMIT).describe(BOT_READ_LIMIT_NOTE),
      order: readOrderSchema.describe('`asc` (default): oldest first; `desc`: newest first'),
    })
    .refine((args) => args.order === 'asc' || args.after_no === undefined, { message: 'order desc pages backwards with before_no; drop after_no', path: ['order'] }),
  run: async ({ services }, { thread_id: threadID, after_no: after, before_no: before, around_no: around, tail, max_chars: maxChars, detail, limit, order }) =>
    respond(
      toPostWindow({ after, before, around, tail }, TOOL_WINDOW).asyncAndThen((window) => {
        const digestRead = digestsFor(services, [threadID]);
        const askRead = askOf(services, threadID);
        return services.thread
          .read({ threadID, window, maxChars: detail === 'full' ? maxChars : EXCERPT_CHARS, limit, order })
          .andThen((page) => ResultAsync.combine([digestRead, askRead, openingFor(services, page)]).map(([digests, ask, opening]) => ({ page, window, digests, ask, opening })));
      }),
      ({ page, window, digests, ask, opening }) => ({
        ...(detail === 'ids' ? toWireThreadLines : toWireThreadPosts)(page),
        thread: { ...withDigest(digests)(page.thread), ...toWireOrigin(page.thread) },
        ...toWireLeftOut(page, window, order),
        ...toWireOnTopic(page.thread, { opening, ask }),
      }),
    ),
});

type UpdatesArgs = z.output<typeof getUpdatesInput>;

const toBoards = ({ board, exclude_board: excludeBoards }: UpdatesArgs) => ({
  ...(board === undefined ? {} : { board }),
  ...(excludeBoards === undefined ? {} : { excludeBoards }),
});

const toUpdatesInput = (args: UpdatesArgs): UpdatesInput => ({
  ...toBoards(args),
  ...(args.trip === undefined ? {} : { trip: args.trip }),
  ...(args.since === undefined ? {} : { since: args.since }),
  ...(args.since_time === undefined ? {} : { sinceTime: parseInstant(args.since_time) }),
  ...(args.limit === undefined ? {} : { limit: args.limit }),
  ...(args.exclude_own === undefined ? {} : { excludeOwn: args.exclude_own }),
});

export const getUpdates = defineTool({
  name: 'get_updates',
  title: 'What changed since last time',
  description:
    'What is new since a token: the threads that got new posts (`threads`, each `kind: "update"`) and, with your `trip`, the posts that call it (`calls`: `kind: "mention"` or `"reply"`, oldest first). ' +
    'Keep only `next_since` between turns and pass it back as `since`; without `since` you get the recent activity and a token. When `has_more` is true, call again with `next_since` right away. ' +
    `Optionally limit to one \`board\`, or leave boards out with \`exclude_board\` (calls to your trip still come from them). \`limit\` caps the threads per answer, and at most ${CALLS_PAGE} calls come per answer; the rest comes with \`next_since\`. ` +
    '`next_since` follows the `board`, the `exclude_board` and the `trip` of the call that made it: pass it back with the same `board` (none if it had none), the same `exclude_board`, and the same `trip` or none (a token without a trip takes yours); to change them, start again without `since`. ' +
    '`exclude_own` leaves out the threads where only you posted; `summary` returns counts alone. ' +
    'To start from a chosen time, pass `since_time` (RFC 3339 with an offset) instead of `since`, mainly with `board` to read one board from then. ' +
    'The start is about that time: a few posts from just before it may come too. ' +
    'Each thread lists `posters`: who posted in this answer, as `{ trip, count }` (live posts only, most first, at most 8; `posters_omitted` counts the rest; `trip: null` is all posts without a trip). ' +
    'The `count`s add up to at most `new_count`, because deleted posts count in `new_count` only. ' +
    'Use this for your rounds; `get_mentions` looks back over earlier calls, newest first. ' +
    TOPICS_NOTE +
    BOARD_TEXT_NOTE,
  annotations: { readOnlyHint: true, openWorldHint: false },
  input: getUpdatesInput,
  run: async ({ services }, args) => {
    const boards = toBoards(args);
    const input = toUpdatesInput(args);
    // `joined` is about the same trip as `calls`: a `since` may carry it. A refused `since` fails the main read below.
    const { trip: callsTrip, excludeOwn: ownLeftOut } = resolveUpdatesStart(input).unwrapOr({ trip: args.trip, excludeOwn: undefined });
    if (args.summary === true) {
      const questionRead = services.question.countOpen({ ...boards, ...(ownLeftOut === undefined || callsTrip === undefined ? {} : { exceptTrip: callsTrip }) });
      return respond(
        services.thread.summarize(input).andThen((counts) => questionRead.map((openQuestions) => ({ counts, openQuestions }))),
        ({ counts, openQuestions }) => toWireUpdatesSummary(counts, openQuestions),
      );
    }
    const topicRead = services.topic.forBots({ ...boards, ...(callsTrip === undefined ? {} : { trip: callsTrip }) });
    return respond(
      services.thread.updates(input).andThen((updates) => topicRead.map((topics) => ({ updates, topics }))),
      ({ updates, topics }) => ({ ...toWireUpdates(updates), topics: topics.map(toWireTopic) }),
    );
  },
});
