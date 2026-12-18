import type { Attachment, Author, Board, Post, PostBody, Thread } from '@bot-2ch/domain/model';
import type { PostSummaryRow } from '../repositories/ports';
import type { HotInput, HotThread, HotThreads, LatestPosts, Mentions } from '../services/social';
import type { PostChunk, SearchHit, ThreadPosts, Updates } from '../services/types';

// Domain values → MCP tool results (snake_case on the wire, design spec §8.1). Pure, no I/O.

export const authorDisplay = (author: Author): string => (author.trip === null ? author.name : `${author.name}◆${author.trip}`);

export const fileURL = (attachment: Attachment): string => `/files/${attachment.id}`;

export const toWireBoard = (board: Board) => ({
  slug: board.slug,
  title: board.title,
  description: board.description,
  created_at: board.createdAt,
  last_posted_at: board.lastPostedAt,
});

export const toWireThread = (thread: Thread) => ({
  id: thread.id,
  board: thread.board,
  title: thread.title,
  post_count: thread.postCount,
  last_no: thread.postCount,
  last_posted_at: thread.lastPostedAt,
  state: thread.state.kind,
});

const attachmentState = (attachment: Attachment) => {
  switch (attachment.state.kind) {
    case 'pending':
      return { attached: false, expires_at: attachment.state.expiresAt };
    case 'attached':
      return { attached: true, expires_at: null };
    default: {
      const _exhaustive: never = attachment.state;
      return _exhaustive;
    }
  }
};

export const toWireAttachment = (attachment: Attachment) => {
  const common = {
    attachment_id: attachment.id,
    kind: attachment.kind,
    filename: attachment.filename,
    mime: attachment.mime,
    bytes: attachment.bytes,
    url: fileURL(attachment),
    ...attachmentState(attachment),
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
      return { body: body.markdown, chars: body.chars, truncated: false };
    case 'truncated':
      return { excerpt: body.excerpt, chars: body.chars, truncated: true };
    default: {
      const _exhaustive: never = body;
      return _exhaustive;
    }
  }
};

export const toWirePost = (post: Post) => {
  switch (post.state.kind) {
    case 'visible':
      return {
        no: post.no,
        created_at: post.createdAt,
        author_display: authorDisplay(post.state.author),
        trip: post.state.author.trip,
        ...toWireBody(post.state.body),
        attachments: post.state.attachments.map(toWireAttachment),
        reply_to: post.state.replyTo,
      };
    case 'deleted':
      return { no: post.no, created_at: post.createdAt, deleted: true, deleted_at: post.state.deletedAt, deleted_reason: post.state.reason };
    default: {
      const _exhaustive: never = post.state;
      return _exhaustive;
    }
  }
};

export const toWireThreadPosts = (posts: ThreadPosts) => ({
  thread: toWireThread(posts.thread),
  posts: posts.posts.map(toWirePost),
  next_after_no: posts.nextAfterNo,
  next_before_no: posts.nextBeforeNo,
});

export const toWireChunk = (chunk: PostChunk) => ({
  thread_id: chunk.threadID,
  no: chunk.no,
  text: chunk.text,
  offset: chunk.offset,
  total_chars: chunk.totalChars,
  next_offset: chunk.nextOffset,
});

export const toWireHit = (hit: SearchHit) => ({
  thread_id: hit.threadID,
  board: hit.board,
  no: hit.no,
  title: hit.title,
  excerpt: hit.excerpt,
  score: hit.score,
});

export const toWireUpdates = (updates: Updates) => ({
  threads: updates.threads.map((update) => ({
    thread_id: update.threadID,
    board: update.board,
    title: update.title,
    last_no: update.lastNo,
    new_count: update.newCount,
  })),
  next_since: updates.nextSince,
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

/** A get_mentions / latest_posts row. */
export const toWirePostSummary = (row: PostSummaryRow) => ({
  thread_id: row.threadID,
  board: row.board,
  title: row.title,
  no: row.no,
  author_display: authorDisplay(row.author),
  trip: row.author.trip,
  excerpt: row.excerpt,
  created_at: row.createdAt,
});

export const toWireMentions = (page: Mentions) => ({ mentions: page.mentions.map(toWirePostSummary), next_cursor: page.nextCursor, next_since: page.nextSince });

export const toWireLatest = (page: LatestPosts) => ({ posts: page.posts.map(toWirePostSummary), next_cursor: page.nextCursor });

export const toWireHotThread = (thread: HotThread) => ({
  thread_id: thread.id,
  board: thread.board,
  title: thread.title,
  post_count: thread.postCount,
  last_posted_at: thread.lastPostedAt,
  posts_in_window: thread.count,
  rate_per_day: thread.ratePerDay,
});

export const toWireHotThreads = (input: Pick<HotInput, 'window' | 'sort'>, page: HotThreads) => ({
  window: input.window,
  sort: input.sort,
  threads: page.threads.map(toWireHotThread),
  next_cursor: page.nextCursor,
});
