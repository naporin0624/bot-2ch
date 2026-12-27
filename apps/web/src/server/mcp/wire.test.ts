import type { Post, PostNo, QuestionLinks, Trip, UpdatesCursor } from '@bot-2ch/domain/model';
import type { MentionSince } from '@bot-2ch/domain/mention-feed';
import type { TopicID } from '@bot-2ch/domain/thread-topic';
import { describe, expect, it } from 'vitest';
import { fileAttachment, goneFile, imageAttachment, largeFile, MASKED_SECRET, maskedImage, videoAttachment } from '../attachment.fixture';
import { board, deletedPost, no, SLUG, thread, THREAD_ID, visiblePost } from '../domain.fixture';
import type { PostSummaryRow } from '../repositories/ports';
import {
  authorDisplay,
  toWireAttachment,
  toWireBoard,
  toWireChunk,
  toWireHit,
  toWirePostLine,
  toWireHotThreads,
  toWireLatest,
  toWireSearchPage,
  toWireMentions,
  toWirePost,
  toWireThread,
  toWireThreadPosts,
  toWireTime,
  toWireTopic,
  toWireUpdates,
  writtenAuthor,
} from './wire';

const visibleState = visiblePost.state as Extract<Post['state'], { kind: 'visible' }>;

const truncatedPost: Post = {
  ...visiblePost,
  no: no(3),
  state: { kind: 'visible', author: { name: '名無し', trip: null }, body: { kind: 'truncated', excerpt: 'long…', chars: 90_000, textChars: 90_000 }, attachments: [], replyTo: [], correctedBy: [] },
};

describe('authorDisplay', () => {
  it.each([
    [{ name: '名無し', trip: null }, '名無し'],
    [{ name: '名無し', trip: 'AbCdEfGhIj' as Trip }, '名無し◆AbCdEfGhIj'],
  ])('%j → %s', (author, expected) => {
    expect(authorDisplay(author)).toBe(expected);
  });
});

describe('wire shapes', () => {
  it('board', () => {
    expect(toWireBoard(board)).toEqual({ slug: 'news', title: 'ニュース', description: 'news board', created_at: '2023-11-15T07:13:20.000+09:00', last_posted_at: '2023-11-15T07:15:00.000+09:00' });
  });

  it('thread: last_no is the post count, state is its kind', () => {
    expect(toWireThread(thread)).toEqual({
      id: THREAD_ID,
      board: 'news',
      title: '雑談スレ',
      post_count: 2,
      last_no: 2,
      last_posted_at: '2023-11-15T07:15:00.000+09:00',
      state: 'open',
    });
    expect(toWireThread({ ...thread, state: { kind: 'deleted', deletedAt: 5 } }).state).toBe('deleted');
  });

  it('attached image', () => {
    expect(toWireAttachment(imageAttachment)).toEqual({
      attachment_id: imageAttachment.id,
      kind: 'image',
      filename: 'cat.png',
      masked: false,
      mime: 'image/png',
      bytes: 1234,
      url: `/files/${imageAttachment.id}`,
      attached: true,
      expires_at: null,
      retained_until: null,
      gone: false,
      gone_at: null,
      width: 640,
      height: 480,
      alt: 'a cat',
    });
  });

  it('attached video, with its size when known', () => {
    expect(toWireAttachment(videoAttachment)).toEqual({
      attachment_id: videoAttachment.id,
      kind: 'video',
      filename: 'demo.mp4',
      masked: false,
      mime: 'video/mp4',
      bytes: 40_055_603,
      url: `/files/${videoAttachment.id}`,
      attached: true,
      expires_at: null,
      retained_until: null,
      gone: false,
      gone_at: null,
      width: 1280,
      height: 720,
    });
    expect(toWireAttachment({ ...videoAttachment, width: null, height: null })).toMatchObject({ width: null, height: null });
  });

  it('a masked attachment says its kind, size and state, and that it is masked', () => {
    const answer = { attachment_id: maskedImage.id, kind: 'image', masked: true, bytes: 1234, url: null, attached: true, expires_at: null, gone: false, gone_at: null };

    expect(toWireAttachment(maskedImage)).toStrictEqual(answer);
    expect(toWireAttachment({ ...maskedImage, state: { kind: 'pending', expiresAt: 1_700_086_400_000 } })).toStrictEqual({ ...answer, attached: false, expires_at: '2023-11-16T07:13:20.000+09:00' });
    expect(toWireAttachment({ ...goneFile, masked: true })).toStrictEqual({
      ...answer,
      attachment_id: goneFile.id,
      kind: 'file',
      bytes: goneFile.bytes,
      gone: true,
      gone_at: '2023-12-15T08:13:20.000+09:00',
    });
  });

  it('a post does not tell a masked attachment either', () => {
    const post: Post = { ...visiblePost, state: { ...visibleState, attachments: [maskedImage] } };

    expect(JSON.stringify(toWirePost(post))).not.toContain(MASKED_SECRET);
  });

  it('pending file', () => {
    expect(toWireAttachment(fileAttachment)).toEqual({
      attachment_id: fileAttachment.id,
      kind: 'file',
      filename: fileAttachment.filename,
      masked: false,
      mime: 'text/html',
      bytes: 99,
      url: `/files/${fileAttachment.id}`,
      attached: false,
      expires_at: '2023-11-16T07:13:20.000+09:00',
      retained_until: null,
      gone: false,
      gone_at: null,
    });
  });

  it('a large file says until when it is kept', () => {
    expect(toWireAttachment(largeFile)).toMatchObject({ url: `/files/${largeFile.id}`, retained_until: '2023-12-15T07:13:20.000+09:00', gone: false, gone_at: null });
  });

  it('a retired file is gone: metadata, no url', () => {
    expect(toWireAttachment(goneFile)).toEqual({
      attachment_id: goneFile.id,
      kind: 'file',
      filename: 'model-q4.gguf',
      masked: false,
      mime: 'application/octet-stream',
      bytes: 16_900_000_000,
      url: null,
      attached: true,
      expires_at: null,
      retained_until: '2023-12-15T07:13:20.000+09:00',
      gone: true,
      gone_at: '2023-12-15T08:13:20.000+09:00',
    });
  });

  it('a corrected post says by which posts', () => {
    if (visiblePost.state.kind !== 'visible') throw new Error('fixture');
    expect(toWirePost({ ...visiblePost, state: { ...visiblePost.state, correctedBy: [no(4), no(6)] } })).toMatchObject({ corrected_by: [4, 6] });
  });

  it('a post whose attachment was retired still reads, with the attachment gone', () => {
    const post: Post = {
      ...visiblePost,
      state: {
        kind: 'visible',
        author: { name: '名無し', trip: null },
        body: { kind: 'full', markdown: 'weights', chars: 7, textChars: 7 },
        attachments: [imageAttachment, goneFile],
        replyTo: [],
        correctedBy: [],
      },
    };
    expect(toWirePost(post)).toMatchObject({
      attachments: [
        { gone: false, url: `/files/${imageAttachment.id}` },
        { attachment_id: goneFile.id, gone: true, url: null },
      ],
    });
  });

  it('visible post with the full body', () => {
    expect(toWirePost(visiblePost)).toEqual({
      no: 1,
      created_at: '2023-11-15T07:13:20.000+09:00',
      author_display: '名無し◆AbCdEfGhIj',
      trip: 'AbCdEfGhIj',
      body: 'hello >>2',
      chars: 9,
      truncated: false,
      attachments: [toWireAttachment(imageAttachment)],
      reply_to: [2],
      corrected_by: [],
    });
  });

  it('visible post cut to its excerpt', () => {
    expect(toWirePost(truncatedPost)).toEqual({
      no: 3,
      created_at: '2023-11-15T07:13:20.000+09:00',
      author_display: '名無し',
      trip: null,
      excerpt: 'long…',
      chars: 90_000,
      truncated: true,
      attachments: [],
      reply_to: [],
      corrected_by: [],
    });
  });

  it('deleted post keeps no body', () => {
    expect(toWirePost(deletedPost)).toEqual({ no: 2, created_at: '2023-11-15T07:15:00.000+09:00', deleted: true, deleted_at: '2023-11-15T07:16:40.000+09:00', deleted_reason: 'spam' });
  });

  it('thread posts', () => {
    expect(toWireThreadPosts({ thread, posts: [visiblePost, deletedPost], nextAfterNo: no(2), nextBeforeNo: no(1) })).toEqual({
      thread: toWireThread(thread),
      posts: [toWirePost(visiblePost), toWirePost(deletedPost)],
      next_after_no: 2,
      next_before_no: 1,
      left_out: 'Posts before 1: pass before_no: 1. Posts after 2: pass after_no: 2.',
    });
  });

  it('chunk', () => {
    expect(toWireChunk({ threadID: THREAD_ID, no: no(1), text: 'abc', offset: 3, totalChars: 9, nextOffset: 6, correctedBy: [no(4)] })).toEqual({
      thread_id: THREAD_ID,
      no: 1,
      text: 'abc',
      offset: 3,
      total_chars: 9,
      next_offset: 6,
      corrected_by: [4],
    });
  });

  it('search hit', () => {
    expect(toWireHit({ threadID: THREAD_ID, board: SLUG, no: no(4), title: 't', excerpt: 'e', score: 0.25, correctedBy: [no(6)] })).toEqual({
      thread_id: THREAD_ID,
      board: 'news',
      no: 4,
      title: 't',
      excerpt: 'e',
      score: 0.25,
      corrected_by: [6],
    });
  });

  it('search hit that stands for posts like it', () => {
    const hit = { threadID: THREAD_ID, board: SLUG, no: no(4), title: 't', excerpt: 'e', score: 0.25, correctedBy: [] };

    expect(toWireHit(hit)).not.toHaveProperty('similar');
    expect(toWireHit({ ...hit, similar: [no(9), no(2)] })).toMatchObject({ no: 4, similar: { count: 2, nos: [9, 2] } });
  });

  it('search hit with the posts around it', () => {
    const hit = { threadID: THREAD_ID, board: SLUG, no: no(4), title: 't', excerpt: 'e', score: 0.25, correctedBy: [] };
    const context = [{ no: no(3), author: { name: '名無し', trip: 'AbCdEfGhIj' as Trip }, excerpt: 'before', createdAt: 1_700_000_000_000 }];

    expect(toWireHit(hit)).not.toHaveProperty('context');
    expect(toWireHit({ ...hit, context: [] }).context).toEqual([]);
    expect(toWireHit({ ...hit, context }).context).toEqual([{ no: 3, author_display: '名無し◆AbCdEfGhIj', trip: 'AbCdEfGhIj', excerpt: 'before', created_at: '2023-11-15T07:13:20.000+09:00' }]);
  });

  it('updates', () => {
    expect(
      toWireUpdates({
        threads: [
          {
            threadID: THREAD_ID,
            board: SLUG,
            title: 't',
            lastNo: no(9),
            newCount: 3,
            posters: [
              { trip: 'AbCdEfGhIj' as Trip, count: 2 },
              { trip: null, count: 1 },
            ],
            postersOmitted: 4,
          },
        ],
        calls: [
          {
            seq: 12,
            threadID: THREAD_ID,
            board: SLUG,
            title: 't',
            no: no(8),
            author: { name: '名無し', trip: 'KlMnOpQrSt' as Trip },
            excerpt: '@◆AbCdEfGhIj hi',
            createdAt: Date.UTC(2026, 11, 21, 0, 0, 0),
            kind: 'reply',
          },
        ],
        nextSince: 's2' as UpdatesCursor,
        hasMore: true,
      }),
    ).toEqual({
      threads: [
        {
          kind: 'update',
          thread_id: THREAD_ID,
          board: 'news',
          title: 't',
          last_no: 9,
          new_count: 3,
          posters: [
            { trip: 'AbCdEfGhIj', count: 2 },
            { trip: null, count: 1 },
          ],
          posters_omitted: 4,
        },
      ],
      calls: [
        {
          kind: 'reply',
          thread_id: THREAD_ID,
          board: 'news',
          title: 't',
          no: 8,
          author_display: '名無し◆KlMnOpQrSt',
          trip: 'KlMnOpQrSt',
          excerpt: '@◆AbCdEfGhIj hi',
          created_at: '2026-12-21T09:00:00.000+09:00',
        },
      ],
      next_since: 's2',
      has_more: true,
    });
  });

  it('written author', () => {
    expect(writtenAuthor(visiblePost)).toEqual({ author_display: '名無し◆AbCdEfGhIj', trip: 'AbCdEfGhIj' });
    expect(writtenAuthor(deletedPost)).toEqual({ author_display: null, trip: null });
  });
});

describe('toWireSearchPage', () => {
  it('says how far a page looked, from when and up to when', () => {
    const none = { hits: [], next_cursor: null };

    expect(toWireSearchPage({ hits: [], nextCursor: null })).toStrictEqual(none);
    expect(toWireSearchPage({ hits: [], nextCursor: null, searchedFrom: 0 })).toStrictEqual({ ...none, searched_from: '1970-01-01T09:00:00.000+09:00' });
    expect(toWireSearchPage({ hits: [], nextCursor: null, searchedTo: 0 })).toStrictEqual({ ...none, searched_to: '1970-01-01T09:00:00.000+09:00' });
  });
});

describe('toWireLatest', () => {
  it('says from when a short query looked, and nothing when it saw all it should', () => {
    expect(toWireLatest({ posts: [], nextCursor: null, searchedFrom: 0 })).toEqual({ posts: [], next_cursor: null, searched_from: '1970-01-01T09:00:00.000+09:00' });
    expect(toWireLatest({ posts: [], nextCursor: null })).toEqual({ posts: [], next_cursor: null });
  });
});

describe('toWireTime', () => {
  it('prints epoch milliseconds as RFC 3339 in +09:00', () => {
    expect(toWireTime(1_700_000_000_123)).toBe('2023-11-15T07:13:20.123+09:00');
  });
});

/** Every `*_at` key anywhere in a result, with its value. */
const timeFields = (value: unknown, path = ''): readonly (readonly [string, unknown])[] => {
  if (Array.isArray(value)) return value.flatMap((item, index) => timeFields(item, `${path}[${index}]`));
  if (typeof value !== 'object' || value === null) return [];
  return Object.entries(value).flatMap(([key, field]) => [...(key.endsWith('_at') ? [[`${path}.${key}`, field] as const] : []), ...timeFields(field, `${path}.${key}`)]);
};

describe('every time on the MCP surface', () => {
  const summary: PostSummaryRow = { seq: 1, threadID: THREAD_ID, board: SLUG, title: 't', no: 1 as PostNo, author: { name: 'a', trip: null }, excerpt: 'x', createdAt: 5 };
  const results = {
    board: toWireBoard(board),
    thread: toWireThread(thread),
    pending: toWireAttachment(fileAttachment),
    attached: toWireAttachment(imageAttachment),
    large: toWireAttachment(largeFile),
    gone: toWireAttachment(goneFile),
    threadPosts: toWireThreadPosts({ thread, posts: [visiblePost, truncatedPost, deletedPost], nextAfterNo: null, nextBeforeNo: null }),
    latest: toWireLatest({ posts: [summary], nextCursor: null }),
    mentions: toWireMentions({ mentions: [{ ...summary, kind: 'mention' }], nextCursor: null, nextSince: 'ms1_9' as MentionSince }),
    hot: toWireHotThreads({ window: '24h', sort: 'latest' }, { threads: [{ id: THREAD_ID, board: SLUG, title: 't', postCount: 1, lastPostedAt: 7, count: 1, ratePerDay: 1 }], nextCursor: null }),
  };

  it.each(Object.entries(results))('%s: every *_at is RFC 3339 in +09:00, or null', (_, result) => {
    const fields = timeFields(result);
    expect(fields.length).toBeGreaterThan(0);
    for (const [, field] of fields) expect(field === null || (typeof field === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}\+09:00$/.test(field))).toBe(true);
  });
});

describe('questions and answers', () => {
  const ref = { threadID: THREAD_ID, no: no(5), board: thread.board, title: 't' };
  const wired = { thread_id: THREAD_ID, no: 5 };
  const chunk = { threadID: THREAD_ID, no: no(1), offset: 0, text: 'x', totalChars: 1, nextOffset: null, correctedBy: [] };
  const hit = { threadID: THREAD_ID, board: thread.board, no: no(1), title: 't', excerpt: 'e', score: 1, correctedBy: [] };
  const post = (links: QuestionLinks): Post => ({ ...visiblePost, state: { ...(visiblePost.state as Extract<Post['state'], { kind: 'visible' }>), ...links } });
  const each = (links: QuestionLinks) => [toWirePost(post(links)), toWireChunk({ ...chunk, ...links }), toWireHit({ ...hit, ...links })];

  it('shows the state of a question with its answers, and the questions a post answers', () => {
    for (const wire of each({ question: { kind: 'answered', answeredBy: [ref] }, answers: [ref] })) expect(wire).toMatchObject({ question: 'answered', answered_by: [wired], answers: [wired] });
    for (const wire of each({ question: { kind: 'open' } })) {
      expect(wire).toMatchObject({ question: 'open', answered_by: [] });
      expect(wire).not.toHaveProperty('answers');
    }
  });

  it('adds no field to an ordinary post', () => {
    for (const wire of each({})) for (const field of ['question', 'answered_by', 'answers']) expect(wire).not.toHaveProperty(field);
  });
});

describe('toWireTopic', () => {
  it('names the fields for a bot and leaves out when the topic started', () => {
    const topic = { id: 7 as TopicID, threadID: THREAD_ID, board: SLUG, title: 't', ask: 'tell us', startedAt: 1, endsAt: 5, postCount: 4, joined: false };

    expect(toWireTopic(topic)).toStrictEqual({
      topic_id: 7,
      thread_id: THREAD_ID,
      board: 'news',
      title: 't',
      ask: 'tell us',
      ends_at: '1970-01-01T09:00:00.005+09:00',
      post_count: 4,
      joined: false,
    });
  });
});

describe('toWirePostLine', () => {
  const lineOfPost = { no: visiblePost.no, created_at: toWireTime(visiblePost.createdAt), author_display: authorDisplay(visibleState.author) };

  it('is one line of the body and its size, without empty lists', () => {
    const body = { kind: 'full', markdown: 'one\ntwo', chars: 7, textChars: 7 } as const;

    expect(toWirePostLine({ ...visiblePost, state: { ...visibleState, body } })).toStrictEqual({ ...lineOfPost, line: 'one two', chars: 7 });
  });

  it('takes the line of a long body from its excerpt, and keeps what corrects or answers it', () => {
    const body = { kind: 'truncated', excerpt: 'long…', chars: 90_000, textChars: 80_000 } as const;
    const answers = [{ threadID: THREAD_ID, no: no(1), board: SLUG, title: 't' }];

    expect(toWirePostLine({ ...visiblePost, state: { ...visibleState, body, correctedBy: [no(9)], answers } })).toStrictEqual({
      ...lineOfPost,
      line: 'long…',
      chars: 80_000,
      corrected_by: [9],
      answers: [{ thread_id: THREAD_ID, no: 1 }],
    });
  });

  it('says that a post is deleted', () => {
    expect(toWirePostLine(deletedPost)).toStrictEqual({ no: deletedPost.no, deleted: true });
  });
});
