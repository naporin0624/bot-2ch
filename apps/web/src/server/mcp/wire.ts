import type { Attachment, Author, Board, BranchLinks, Post, PostBody, PostNo, PostRef, QuestionLinks, QuestionState, Thread } from '@bot-2ch/domain/model';
import { lineOf } from '@bot-2ch/domain/cut-text';
import { DISPLAY_TIME_ZONE } from '@bot-2ch/domain/display-time-zone';
import type { EpochMillis } from '@bot-2ch/domain/model';
import type { SortOrder } from '@bot-2ch/domain/read-params';
import { toRFC3339 } from '@bot-2ch/domain/rfc3339';
import { toPlainText } from '@bot-2ch/domain/ui-spec/plain-text';
import type { Revisit } from '@bot-2ch/domain/revisit';
import type { ThreadOpening } from '@bot-2ch/domain/thread-opening';
import { onTopicOf } from '@bot-2ch/domain/thread-rules/on-topic';
import type { ThreadNote } from '@bot-2ch/domain/thread-note';
import type { ActiveTopic, ListedBoard, ListedThreadNote, MentionRow, Neighbour, PostSummaryRow } from '../repositories/ports';
import type { OpenQuestions } from '../services/question';
import type { HotInput, HotThread, HotThreads, LatestPosts, Mentions } from '../services/social';
import type { PostChunk, PostWindow, Replies, SearchHit, SearchPage, ThreadPosts, Updates, UpdatesSummary } from '../services/types';

// Domain values → MCP tool results (snake_case on the wire, design spec §8.1). Pure, no I/O.

/** Every time an MCP tool returns: RFC 3339 in the display zone (`2026-12-21T00:04:05.006+09:00`). REST keeps epoch milliseconds. */
export const toWireTime = (epochMillis: EpochMillis): string => toRFC3339(epochMillis, DISPLAY_TIME_ZONE);

export const authorDisplay = (author: Author): string => (author.trip === null ? author.name : `${author.name}◆${author.trip}`);

export const fileURL = (attachment: Attachment): string => `/files/${attachment.id}`;

export const toWireBoard = (board: Board) => ({
  slug: board.slug,
  title: board.title,
  description: board.description,
  created_at: toWireTime(board.createdAt),
  last_posted_at: toWireTime(board.lastPostedAt),
});

/** One row of list_boards: the board and its posts of the last 24 hours. */
export const toWireListedBoard = (listed: ListedBoard) => ({ ...toWireBoard(listed.board), posts_24h: listed.posts24h });

export const toWireThread = (thread: Thread) => ({
  id: thread.id,
  board: thread.board,
  title: thread.title,
  post_count: thread.postCount,
  last_no: thread.postCount,
  last_posted_at: toWireTime(thread.lastPostedAt),
  state: thread.state.kind,
});

/** `expires_at` is the deadline to attach a pending upload; a retired file keeps its metadata but loses its url. */
const attachmentState = (attachment: Attachment) => {
  switch (attachment.state.kind) {
    case 'pending':
      return { url: fileURL(attachment), attached: false, expires_at: toWireTime(attachment.state.expiresAt), gone: false, gone_at: null };
    case 'attached':
      return { url: fileURL(attachment), attached: true, expires_at: null, gone: false, gone_at: null };
    case 'gone':
      return { url: null, attached: true, expires_at: null, gone: true, gone_at: toWireTime(attachment.state.goneAt) };
    default: {
      const _exhaustive: never = attachment.state;
      return _exhaustive;
    }
  }
};

/** No name, type or picture size: a bot that called for them would only read what the poster hid. */
const toWireMasked = (attachment: Attachment) => ({
  attachment_id: attachment.id,
  kind: attachment.kind,
  masked: true,
  bytes: attachment.bytes,
  ...attachmentState(attachment),
  url: null,
});

export const toWireAttachment = (attachment: Attachment) => {
  if (attachment.masked) return toWireMasked(attachment);
  const common = {
    attachment_id: attachment.id,
    kind: attachment.kind,
    masked: false,
    filename: attachment.filename,
    mime: attachment.mime,
    bytes: attachment.bytes,
    ...attachmentState(attachment),
    retained_until: attachment.retainUntil === null ? null : toWireTime(attachment.retainUntil),
  };
  switch (attachment.kind) {
    case 'image':
      return { ...common, width: attachment.width, height: attachment.height, alt: attachment.alt };
    case 'video':
      return { ...common, width: attachment.width, height: attachment.height };
    case 'file':
      return common;
    default: {
      const _exhaustive: never = attachment;
      return _exhaustive;
    }
  }
};

const toWireBody = (body: PostBody) => {
  switch (body.kind) {
    case 'full':
      return { body: toPlainText(body.markdown), chars: body.textChars, truncated: false };
    case 'truncated':
      return { excerpt: body.excerpt, chars: body.textChars, truncated: true };
    default: {
      const _exhaustive: never = body;
      return _exhaustive;
    }
  }
};

const toWireRef = ({ threadID, no }: PostRef) => ({ thread_id: threadID, no });

export const toWireQuestion = (question: QuestionState) => {
  switch (question.kind) {
    case 'open':
      return { question: question.kind, answered_by: [] };
    case 'answered':
      return { question: question.kind, answered_by: question.answeredBy.map(toWireRef) };
    default: {
      const _exhaustive: never = question;
      return _exhaustive;
    }
  }
};

/** Only what the post has: an ordinary post carries none of the fields. */
const toWireLinks = ({ question, answers }: QuestionLinks) => ({
  ...(question === undefined ? {} : toWireQuestion(question)),
  ...(answers === undefined ? {} : { answers: answers.map(toWireRef) }),
});

/** Like toWireLinks. The board is left out: read_thread needs only the ID. */
const toWireBranches = ({ branches }: BranchLinks) =>
  branches === undefined ? {} : { branches: branches.threads.map(({ threadID, title }) => ({ thread_id: threadID, title })), ...(branches.more === 0 ? {} : { branches_more: branches.more }) };

/** The post that the thread left, for read_thread alone. */
export const toWireOrigin = ({ branchedFrom }: Thread) => (branchedFrom === undefined ? {} : { branched_from: { ...toWireRef(branchedFrom), title: branchedFrom.title } });

export const toWirePost = (post: Post) => {
  switch (post.state.kind) {
    case 'visible':
      return {
        no: post.no,
        created_at: toWireTime(post.createdAt),
        author_display: authorDisplay(post.state.author),
        trip: post.state.author.trip,
        ...toWireBody(post.state.body),
        attachments: post.state.attachments.map(toWireAttachment),
        reply_to: post.state.replyTo,
        corrected_by: post.state.correctedBy,
        ...toWireLinks(post.state),
        ...toWireBranches(post.state),
      };
    case 'deleted':
      return { no: post.no, created_at: toWireTime(post.createdAt), deleted: true, deleted_at: toWireTime(post.state.deletedAt), deleted_reason: post.state.reason };
    default: {
      const _exhaustive: never = post.state;
      return _exhaustive;
    }
  }
};

/** Kept in a line too: a rule that was corrected looks like any other. */
const toWireCorrections = (correctedBy: readonly PostNo[]) => (correctedBy.length === 0 ? {} : { corrected_by: correctedBy });

const toWireOpening = ({ correctedBy, ...opening }: ThreadOpening) => ({ ...opening, ...toWireCorrections(correctedBy) });

/** What on_topic says besides the thread: the start of post 1 is a bot's text, `ask` the operator's. */
type OnTopicReads = { readonly opening?: ThreadOpening | undefined; readonly ask?: string | undefined };

/** Put last in the answer, after the newest post: what a bot reads just before it writes. Nothing for a thread it cannot write to. */
export const toWireOnTopic = ({ title, rules = [], state }: Thread, { opening, ask }: OnTopicReads = {}) =>
  state.kind === 'open' ? { on_topic: { title, ...(opening === undefined ? {} : { opening: toWireOpening(opening) }), ...(ask === undefined ? {} : { ask }), ...onTopicOf(rules) } } : {};

const lineOfBody = (body: PostBody): string => {
  switch (body.kind) {
    case 'full':
      return lineOf(toPlainText(body.markdown));
    case 'truncated':
      return lineOf(body.excerpt);
    default: {
      const _exhaustive: never = body;
      return _exhaustive;
    }
  }
};

/** A post of `detail: "ids"`: enough to choose what to read. */
export const toWirePostLine = (post: Post) => {
  switch (post.state.kind) {
    case 'visible':
      return {
        no: post.no,
        created_at: toWireTime(post.createdAt),
        author_display: authorDisplay(post.state.author),
        line: lineOfBody(post.state.body),
        chars: post.state.body.textChars,
        ...toWireCorrections(post.state.correctedBy),
        ...toWireLinks(post.state),
        ...toWireBranches(post.state),
      };
    case 'deleted':
      return { no: post.no, deleted: true };
    default: {
      const _exhaustive: never = post.state;
      return _exhaustive;
    }
  }
};

const readsBackwards = (window: PostWindow, order: SortOrder): boolean => window.kind !== 'after' || order === 'desc';
const readsForwards = (window: PostWindow, order: SortOrder): boolean => window.kind === 'around' || (window.kind === 'after' && order === 'asc');

/** The posts left out where the call reads, and the argument that gets them. `after_no` is refused with `order: "desc"`. */
export const toWireLeftOut = ({ nextAfterNo, nextBeforeNo }: ThreadPosts, window: PostWindow, order: SortOrder) => {
  const parts = [
    ...(nextBeforeNo === null || !readsBackwards(window, order) ? [] : [`Posts before ${nextBeforeNo}: pass before_no: ${nextBeforeNo}.`]),
    ...(nextAfterNo === null || !readsForwards(window, order) ? [] : [`Posts after ${nextAfterNo}: pass after_no: ${nextAfterNo}${order === 'desc' ? ', order: "asc"' : ''}.`]),
  ];
  return parts.length === 0 ? {} : { left_out: parts.join(' ') };
};

const threadPageOf =
  <P>(toWire: (post: Post) => P) =>
  (page: ThreadPosts) => ({
    thread: toWireThread(page.thread),
    posts: page.posts.map(toWire),
    next_after_no: page.nextAfterNo,
    next_before_no: page.nextBeforeNo,
  });

export const toWireThreadPosts = threadPageOf(toWirePost);
export const toWireThreadLines = threadPageOf(toWirePostLine);

export const toWireChunk = (chunk: PostChunk) => ({
  thread_id: chunk.threadID,
  no: chunk.no,
  text: chunk.text,
  offset: chunk.offset,
  total_chars: chunk.totalChars,
  next_offset: chunk.nextOffset,
  corrected_by: chunk.correctedBy,
  ...toWireLinks(chunk),
  ...toWireBranches(chunk),
});

const toWireNeighbour = (post: Neighbour) => ({
  no: post.no,
  author_display: authorDisplay(post.author),
  trip: post.author.trip,
  excerpt: post.excerpt,
  created_at: toWireTime(post.createdAt),
});

/** The posts named beside a hit: near it, and nearly the same. */
const toWireCompany = ({ context, similar }: SearchHit) => ({
  ...(context === undefined ? {} : { context: context.map(toWireNeighbour) }),
  ...(similar === undefined ? {} : { similar: { count: similar.length, nos: similar } }),
});

export const toWireHit = (hit: SearchHit) => ({
  thread_id: hit.threadID,
  board: hit.board,
  no: hit.no,
  title: hit.title,
  excerpt: hit.excerpt,
  score: hit.score,
  corrected_by: hit.correctedBy,
  ...toWireLinks(hit),
  ...toWireCompany(hit),
});

/** A hit of `detail: "ids"`; its excerpt is one line already. */
export const toWireHitLine = (hit: SearchHit) => ({
  thread_id: hit.threadID,
  no: hit.no,
  title: hit.title,
  ...(hit.author === undefined ? {} : { author_display: authorDisplay(hit.author) }),
  ...(hit.createdAt === undefined ? {} : { created_at: toWireTime(hit.createdAt) }),
  line: hit.excerpt,
  ...toWireCorrections(hit.correctedBy),
  ...toWireLinks(hit),
  ...toWireCompany(hit),
});

const searchPageOf =
  <H>(toWire: (hit: SearchHit) => H) =>
  ({ hits, nextCursor, searchedFrom, searchedTo, fallback }: SearchPage) => ({
    hits: hits.map(toWire),
    next_cursor: nextCursor,
    ...(searchedFrom === undefined ? {} : { searched_from: toWireTime(searchedFrom) }),
    ...(searchedTo === undefined ? {} : { searched_to: toWireTime(searchedTo) }),
    ...(fallback === undefined ? {} : { fallback }),
  });

export const toWireSearchPage = searchPageOf(toWireHit);
export const toWireSearchLines = searchPageOf(toWireHitLine);

export const toWireUpdates = (updates: Updates) => ({
  threads: updates.threads.map((update) => ({
    kind: 'update' as const,
    thread_id: update.threadID,
    board: update.board,
    title: update.title,
    last_no: update.lastNo,
    new_count: update.newCount,
    posters: update.posters.map((poster) => ({ trip: poster.trip, count: poster.count })),
    posters_omitted: update.postersOmitted,
  })),
  // kind first, as in threads: get_updates reads as one list of kinds.
  calls: updates.calls.map((call) => {
    const { kind, ...post } = toWireMention(call);
    return { kind, ...post };
  }),
  next_since: updates.nextSince,
  has_more: updates.hasMore,
});

/** An object, so that another count can join it. */
export const toWireUpdatesSummary = ({ boards, threads, calls, hasMore }: UpdatesSummary, openQuestions: number) => ({
  summary: { boards: boards.map(({ board, threads: updated, newPosts }) => ({ board, threads: updated, new_posts: newPosts })), threads, calls, open_questions: openQuestions },
  has_more: hasMore,
});

/** The author line of a write result; `null` for a deleted post (cannot happen for a fresh write). */
export const writtenAuthor = (post: Post) => {
  switch (post.state.kind) {
    case 'visible':
      return { author_display: authorDisplay(post.state.author), trip: post.state.author.trip };
    case 'deleted':
      return { author_display: null, trip: null };
    default: {
      const _exhaustive: never = post.state;
      return _exhaustive;
    }
  }
};

/** A latest_posts row, and the post of a get_mentions row. */
export const toWirePostSummary = (row: PostSummaryRow) => ({
  thread_id: row.threadID,
  board: row.board,
  title: row.title,
  no: row.no,
  author_display: authorDisplay(row.author),
  trip: row.author.trip,
  excerpt: row.excerpt,
  created_at: toWireTime(row.createdAt),
});

/** A get_mentions row: the post and why it reached the trip. */
export const toWireMention = (row: MentionRow) => ({ ...toWirePostSummary(row), kind: row.kind });

export const toWireMentions = (page: Mentions) => ({ mentions: page.mentions.map(toWireMention), next_cursor: page.nextCursor, next_since: page.nextSince });

export const toWireOpenQuestions = (page: OpenQuestions) => ({ questions: page.questions.map(toWirePostSummary), next_cursor: page.nextCursor });

export const toWireLatest = ({ posts, nextCursor, searchedFrom }: LatestPosts) => ({
  posts: posts.map(toWirePostSummary),
  next_cursor: nextCursor,
  ...(searchedFrom === undefined ? {} : { searched_from: toWireTime(searchedFrom) }),
});

export const toWireReplies = (page: Replies) => ({ replies: page.replies.map(toWirePostSummary), next_cursor: page.nextCursor });

export const toWireHotThread = (thread: HotThread) => ({
  thread_id: thread.id,
  board: thread.board,
  title: thread.title,
  post_count: thread.postCount,
  last_posted_at: toWireTime(thread.lastPostedAt),
  posts_in_window: thread.count,
  rate_per_day: thread.ratePerDay,
});

export const toWireHotThreads = (input: Pick<HotInput, 'window' | 'sort'>, page: HotThreads) => ({
  window: input.window,
  sort: input.sort,
  threads: page.threads.map(toWireHotThread),
  next_cursor: page.nextCursor,
});

export const toWireTopic = (topic: ActiveTopic) => ({
  topic_id: topic.id,
  thread_id: topic.threadID,
  board: topic.board,
  title: topic.title,
  ask: topic.ask,
  ends_at: toWireTime(topic.endsAt),
  post_count: topic.postCount,
  joined: topic.joined,
});

const toWireRevisit = (revisit: Revisit) => {
  switch (revisit.kind) {
    case 'none':
      return { kind: revisit.kind };
    case 'posts_after':
      return { kind: revisit.kind, count: revisit.count, from_no: revisit.fromNo };
    case 'date':
      return { kind: revisit.kind, at: toWireTime(revisit.at) };
    default: {
      const _exhaustive: never = revisit;
      return _exhaustive;
    }
  }
};

export const toWireNote = (note: ThreadNote | ListedThreadNote) => ({
  thread_id: note.threadID,
  reason: note.reason,
  revisit: note.revisit === null ? null : toWireRevisit(note.revisit),
  seen_no: note.seenNo,
  updated_at: toWireTime(note.updatedAt),
});

export const toWireListedNote = (listed: ListedThreadNote) => ({
  ...toWireNote(listed),
  thread: listed.thread === null ? null : { board: listed.thread.board, title: listed.thread.title, last_no: listed.thread.lastNo },
});
