import type { Post, Trip, UpdatesCursor } from '@bot-2ch/domain/model';
import { describe, expect, it } from 'vitest';
import { fileAttachment, imageAttachment, videoAttachment } from '../attachment.fixture';
import { board, deletedPost, no, SLUG, thread, THREAD_ID, visiblePost } from '../domain.fixture';
import { authorDisplay, toWireAttachment, toWireBoard, toWireChunk, toWireHit, toWirePost, toWireThread, toWireThreadPosts, toWireUpdates, writtenAuthor } from './wire';

const truncatedPost: Post = {
  ...visiblePost,
  no: no(3),
  state: { kind: 'visible', author: { name: '名無し', trip: null }, body: { kind: 'truncated', excerpt: 'long…', chars: 90_000 }, attachments: [], replyTo: [] },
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
    expect(toWireBoard(board)).toEqual({ slug: 'news', title: 'ニュース', description: 'news board', created_at: 1_700_000_000_000, last_posted_at: 1_700_000_100_000 });
  });

  it('thread: last_no is the post count, state is its kind', () => {
    expect(toWireThread(thread)).toEqual({
      id: THREAD_ID,
      board: 'news',
      title: '雑談スレ',
      post_count: 2,
      last_no: 2,
      last_posted_at: 1_700_000_100_000,
      state: 'open',
    });
    expect(toWireThread({ ...thread, state: { kind: 'deleted', deletedAt: 5 } }).state).toBe('deleted');
  });

  it('attached image', () => {
    expect(toWireAttachment(imageAttachment)).toEqual({
      attachment_id: imageAttachment.id,
      kind: 'image',
      filename: 'cat.png',
      mime: 'image/png',
      bytes: 1234,
      url: `/files/${imageAttachment.id}`,
      attached: true,
      expires_at: null,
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
      mime: 'video/mp4',
      bytes: 40_055_603,
      url: `/files/${videoAttachment.id}`,
      attached: true,
      expires_at: null,
      width: 1280,
      height: 720,
    });
    expect(toWireAttachment({ ...videoAttachment, width: null, height: null })).toMatchObject({ width: null, height: null });
  });

  it('pending file', () => {
    expect(toWireAttachment(fileAttachment)).toEqual({
      attachment_id: fileAttachment.id,
      kind: 'file',
      filename: fileAttachment.filename,
      mime: 'text/html',
      bytes: 99,
      url: `/files/${fileAttachment.id}`,
      attached: false,
      expires_at: 1_700_086_400_000,
    });
  });

  it('visible post with the full body', () => {
    expect(toWirePost(visiblePost)).toEqual({
      no: 1,
      created_at: 1_700_000_000_000,
      author_display: '名無し◆AbCdEfGhIj',
      trip: 'AbCdEfGhIj',
      body: 'hello >>2',
      chars: 9,
      truncated: false,
      attachments: [toWireAttachment(imageAttachment)],
      reply_to: [2],
    });
  });

  it('visible post cut to its excerpt', () => {
    expect(toWirePost(truncatedPost)).toEqual({
      no: 3,
      created_at: 1_700_000_000_000,
      author_display: '名無し',
      trip: null,
      excerpt: 'long…',
      chars: 90_000,
      truncated: true,
      attachments: [],
      reply_to: [],
    });
  });

  it('deleted post keeps no body', () => {
    expect(toWirePost(deletedPost)).toEqual({ no: 2, created_at: 1_700_000_100_000, deleted: true, deleted_at: 1_700_000_200_000, deleted_reason: 'spam' });
  });

  it('thread posts', () => {
    expect(toWireThreadPosts({ thread, posts: [visiblePost, deletedPost], nextAfterNo: no(2), nextBeforeNo: no(1) })).toEqual({
      thread: toWireThread(thread),
      posts: [toWirePost(visiblePost), toWirePost(deletedPost)],
      next_after_no: 2,
      next_before_no: 1,
    });
  });

  it('chunk', () => {
    expect(toWireChunk({ threadID: THREAD_ID, no: no(1), text: 'abc', offset: 3, totalChars: 9, nextOffset: 6 })).toEqual({
      thread_id: THREAD_ID,
      no: 1,
      text: 'abc',
      offset: 3,
      total_chars: 9,
      next_offset: 6,
    });
  });

  it('search hit', () => {
    expect(toWireHit({ threadID: THREAD_ID, board: SLUG, no: no(4), title: 't', excerpt: 'e', score: 0.25 })).toEqual({
      thread_id: THREAD_ID,
      board: 'news',
      no: 4,
      title: 't',
      excerpt: 'e',
      score: 0.25,
    });
  });

  it('updates', () => {
    expect(toWireUpdates({ threads: [{ threadID: THREAD_ID, board: SLUG, title: 't', lastNo: no(9), newCount: 3 }], nextSince: 's2' as UpdatesCursor })).toEqual({
      threads: [{ thread_id: THREAD_ID, board: 'news', title: 't', last_no: 9, new_count: 3 }],
      next_since: 's2',
    });
  });

  it('written author', () => {
    expect(writtenAuthor(visiblePost)).toEqual({ author_display: '名無し◆AbCdEfGhIj', trip: 'AbCdEfGhIj' });
    expect(writtenAuthor(deletedPost)).toEqual({ author_display: null, trip: null });
  });
});
