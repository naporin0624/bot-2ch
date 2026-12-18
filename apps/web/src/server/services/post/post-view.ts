import type { Post, PostBody } from '@bot-2ch/domain/model';
import type { PostRecord } from '../../repositories/ports';

type VisibleRecord = Extract<PostRecord['state'], { kind: 'visible' }>;

/** The whole text when it fits `maxChars`, else only the excerpt (design spec §8.1 read_thread). */
export const fitBody = (state: VisibleRecord, text: string | undefined, maxChars: number): PostBody =>
  text !== undefined && state.bodyChars <= maxChars ? { kind: 'full', markdown: text, chars: state.bodyChars } : { kind: 'truncated', excerpt: state.excerpt, chars: state.bodyChars };

/** A stored post as the contract's Post; `body` is used only when the post is visible. */
export const toPost = (record: PostRecord, body: PostBody): Post => {
  const { state } = record;
  switch (state.kind) {
    case 'visible':
      return {
        threadID: record.threadID,
        no: record.no,
        createdAt: record.createdAt,
        state: { kind: 'visible', author: state.author, body, attachments: state.attachments, replyTo: state.replyTo },
      };
    case 'deleted':
      return { threadID: record.threadID, no: record.no, createdAt: record.createdAt, state };
    default: {
      const _exhaustive: never = state;
      return _exhaustive;
    }
  }
};
