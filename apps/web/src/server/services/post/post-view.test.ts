import type { PostBody, PostNo, ThreadID } from '@bot-2ch/domain/model';
import { ok, okAsync } from 'neverthrow';
import type { ResultAsync } from 'neverthrow';
import { describe, expect, it, vi } from 'vitest';
import type { PostRecord } from '../../repositories/ports';
import { fitBody, toPost } from './post-view';
import type { VisibleState } from './post-view';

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

  it('maps a visible record with the body read for it', async () => {
    expect(await toPost(record(visible), (state) => okAsync({ ...body, chars: state.bodyChars }))).toEqual(
      ok({
        threadID: 'T',
        no: 2,
        createdAt: 9,
        state: { kind: 'visible', author: { name: 'a', trip: null }, body, attachments: [], replyTo: [1] },
      }),
    );
  });

  it('maps a deleted record without reading a body', async () => {
    const deleted = { kind: 'deleted' as const, deletedAt: 5, reason: 'spam' };
    const bodyOf = vi.fn<(state: VisibleState) => ResultAsync<PostBody, never>>(() => okAsync(body));

    expect(await toPost(record(deleted), bodyOf)).toEqual(ok({ threadID: 'T', no: 2, createdAt: 9, state: deleted }));
    expect(bodyOf).not.toHaveBeenCalled();
  });
});
