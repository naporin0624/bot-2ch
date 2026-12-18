import type { Board, BoardSlug, PageCursor, Post, PostNo, Thread, ThreadID, Trip } from '@bot-2ch/domain/model';
import { imageAttachment } from './attachment.fixture';

export const SLUG = 'news' as BoardSlug;
export const THREAD_ID = '01JFZ8Y3X5K7M9N0P1Q2R3S4TA' as ThreadID;
export const CURSOR = 'cursor-2' as PageCursor;
export const no = (n: number) => n as PostNo;

export const board: Board = { slug: SLUG, title: 'ニュース', description: 'news board', createdAt: 1_700_000_000_000, lastPostedAt: 1_700_000_100_000 };

export const thread: Thread = {
  id: THREAD_ID,
  board: SLUG,
  title: '雑談スレ',
  createdAt: 1_700_000_000_000,
  lastPostedAt: 1_700_000_100_000,
  postCount: 2,
  state: { kind: 'open' },
};

export const visiblePost: Post = {
  threadID: THREAD_ID,
  no: no(1),
  createdAt: 1_700_000_000_000,
  state: {
    kind: 'visible',
    author: { name: '名無し', trip: 'AbCdEfGhIj' as Trip },
    body: { kind: 'full', markdown: 'hello >>2', chars: 9 },
    attachments: [imageAttachment],
    replyTo: [no(2)],
  },
};

export const deletedPost: Post = {
  threadID: THREAD_ID,
  no: no(2),
  createdAt: 1_700_000_100_000,
  state: { kind: 'deleted', deletedAt: 1_700_000_200_000, reason: 'spam' },
};
