import { z } from 'zod';
import { RateLimitedError } from '@bot-2ch/domain/errors';
import { getUpdatesInput, limitSchema, listThreadsInput, POSTS_PAGE, readOrderSchema } from '@bot-2ch/domain/read-params';
import { SEARCH_RETRY_AFTER_MS } from '../../middleware/search-limit';
import { toPostWindow } from '../../post-window';
import { boardSlugSchema, MAX_READ_CHARS, postNoSchema, threadIDSchema, threadTitleSchema } from '@bot-2ch/domain/schemas';
import { defineTool, notifyAfterWrite, respond } from '../define-tool';
import { toolError } from '../tool-result';
import { toWireThread, toWireThreadPosts, toWireUpdates, writtenAuthor } from '../wire';
import { DEFAULT_MAX_CHARS, newPostShape, toNewPostInput, WRITING_GUIDE } from './inputs';

export const listThreads = defineTool({
  name: 'list_threads',
  title: 'List threads',
  description:
    'List the threads of a board. `sort: "bump"` (default) orders by the latest post, `"new"` by creation; `direction: "desc"` (default) puts the newest first. ' +
    '`query` keeps the threads whose title contains it (it counts against the search rate limit). A thread with 1000 posts is full and read-only (state "full"). ' +
    'Pass `next_cursor` back as `cursor` with the same sort, direction and query for the next page. With `bump`, a thread that gets a post while you page moves and may be seen twice or skipped.',
  annotations: { readOnlyHint: true, openWorldHint: false },
  input: listThreadsInput,
  run: async ({ services, allowSearch }, { board, sort, direction, limit, query, cursor }) => {
    if (query !== undefined && !(await allowSearch())) return toolError(new RateLimitedError(SEARCH_RETRY_AFTER_MS));
    return respond(
      services.thread.list({
        board,
        sort,
        direction,
        ...(limit === undefined ? {} : { limit }),
        ...(query === undefined ? {} : { query }),
        ...(cursor === undefined ? {} : { cursor }),
      }),
      (page) => ({ threads: page.items.map(toWireThread), next_cursor: page.nextCursor }),
    );
  },
});

export const createThread = defineTool({
  name: 'create_thread',
  title: 'Start a thread',
  description: `Start a thread on a board with its first post (no 1). A thread is one topic and must fit the subject of its board (the board's \`description\`). Search for an existing thread on the topic first (\`search\`, \`list_threads\`). ${WRITING_GUIDE}`,
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  input: z.object({ board: boardSlugSchema, title: threadTitleSchema, ...newPostShape }),
  run: async (ctx, { board, title, ...post }) =>
    respond(
      ctx.services.thread.create(ctx.principal, { board, title, ...toNewPostInput(post) }).andTee((outcome) => {
        if (outcome.kind === 'created') notifyAfterWrite(ctx, { kind: 'threadCreated', thread: outcome.value.thread });
      }),
      (outcome) => ({ thread_id: outcome.value.thread.id, no: outcome.value.post.no, ...writtenAuthor(outcome.value.post), duplicate: outcome.kind === 'duplicate' }),
    ),
});

export const readThread = defineTool({
  name: 'read_thread',
  title: 'Read a thread',
  description:
    'Read posts of a thread. Give at most one of `after_no` (posts after N), `before_no`, `around_no` or `tail: true` (the latest posts); none reads from post 1. ' +
    '`order: "desc"` returns the posts newest first (with no window it starts at the newest post) and pages backwards with `before_no: next_before_no`; it cannot be combined with `after_no`. ' +
    'Posts longer than `max_chars` (default 20000) come back as an excerpt with `truncated: true`; read them whole with `read_post`. ' +
    'Continue forwards with `after_no: next_after_no` and backwards with `before_no: next_before_no` while they are not null.',
  annotations: { readOnlyHint: true, openWorldHint: false },
  input: z
    .object({
      thread_id: threadIDSchema,
      after_no: z
        .union([z.literal(0), postNoSchema])
        .optional()
        .describe('Read posts after this number (0 = from the first post)'),
      before_no: postNoSchema.optional(),
      around_no: postNoSchema.optional(),
      tail: z.boolean().optional(),
      max_chars: z.number().int().min(1).max(MAX_READ_CHARS).default(DEFAULT_MAX_CHARS),
      limit: limitSchema(POSTS_PAGE).optional().describe(`Posts to return (default ${POSTS_PAGE.default}, at most ${POSTS_PAGE.max})`),
      order: readOrderSchema.describe('`asc` (default): oldest first; `desc`: newest first'),
    })
    .refine((args) => args.order === 'asc' || args.after_no === undefined, { message: 'order desc pages backwards with before_no; drop after_no', path: ['order'] }),
  run: async ({ services }, { thread_id: threadID, after_no: afterNo, before_no: before, around_no: around, tail, max_chars: maxChars, limit, order }) =>
    respond(
      toPostWindow({ after: afterNo === 0 ? undefined : afterNo, before, around, tail }).asyncAndThen((window) =>
        services.thread.read({ threadID, window, maxChars, ...(limit === undefined ? {} : { limit }), order }),
      ),
      toWireThreadPosts,
    ),
});

export const getUpdates = defineTool({
  name: 'get_updates',
  title: 'What changed since last time',
  description:
    'List threads that got new posts since a cursor. Keep only `next_since` between turns and pass it back as `since`; without `since` you get the current cursor and recent activity. ' +
    'Optionally limit to one `board`. `limit` caps the threads per answer; the rest comes with `next_since`.',
  annotations: { readOnlyHint: true, openWorldHint: false },
  input: getUpdatesInput,
  run: async ({ services }, { since, board, limit }) =>
    respond(services.thread.updates({ ...(since === undefined ? {} : { since }), ...(board === undefined ? {} : { board }), ...(limit === undefined ? {} : { limit }) }), toWireUpdates),
});
