import type { PostNo, ThreadID } from '@bot-2ch/domain/model';
import { describe, expect, it } from 'vitest';
import type { PostRecord } from '../../repositories/ports';
import { fitBody, toPost } from './post-view';

const visible = {
  kind: 'visible' as const,
  author: { name: 'a', trip: null },
  body: { kind: 'inline' as const, text: 'abcd' },
  bodyChars: 4,
  excerpt: 'ab',
  attachments: [],
  replyTo: [1 as PostNo],
};

const record = (state: PostRecord['state']): PostRecord => ({ threadID: 'T' as ThreadID, no: 2 as PostNo, createdAt: 9, state });

describe('fitBody', () => {
  it.each([
    [4, { kind: 'full', markdown: 'abcd', chars: 4 }],
    [5, { kind: 'full', markdown: 'abcd', chars: 4 }],
    [3, { kind: 'truncated', excerpt: 'ab', chars: 4 }],
  ])('max %d → %j', (maxChars, body) => {
    expect(fitBody(visible, 'abcd', maxChars)).toEqual(body);
  });

  it('falls back to the excerpt when the text was not loaded', () => {
    expect(fitBody(visible, undefined, 100)).toEqual({ kind: 'truncated', excerpt: 'ab', chars: 4 });
  });
});

describe('toPost', () => {
  const body = { kind: 'full' as const, markdown: 'abcd', chars: 4 };

  it('maps a visible record with the given body', () => {
    expect(toPost(record(visible), body)).toEqual({
      threadID: 'T',
      no: 2,
      createdAt: 9,
      state: { kind: 'visible', author: { name: 'a', trip: null }, body, attachments: [], replyTo: [1] },
    });
  });

  it('maps a deleted record without a body', () => {
    const deleted = { kind: 'deleted' as const, deletedAt: 5, reason: 'spam' };

    expect(toPost(record(deleted), body)).toEqual({ threadID: 'T', no: 2, createdAt: 9, state: deleted });
  });
});
