// Here and not beside postsShown: the root type check has no Workers types.

import { describe, expect, it } from 'vitest';
import { postsShown } from '../../../../../scripts/lib/context-eval';
import { no, SLUG, thread, THREAD_ID, visiblePost } from '../domain.fixture';
import * as wire from './wire';

describe('postsShown of what the MCP tools answer', () => {
  const shown = { threadID: THREAD_ID, board: SLUG, no: no(1), title: 't', excerpt: 'x', correctedBy: [] };
  const hits = { hits: [{ ...shown, score: 1 }], nextCursor: null };
  const summary = { ...shown, seq: 1, author: { name: 'a', trip: null }, createdAt: 0 };
  const page = { thread, posts: [visiblePost], nextAfterNo: null, nextBeforeNo: null };
  const answers: Readonly<Record<string, () => unknown>> = {
    toWirePost: () => ({ thread_id: THREAD_ID, ...wire.toWirePost(visiblePost) }),
    toWirePostLine: () => ({ thread_id: THREAD_ID, ...wire.toWirePostLine(visiblePost) }),
    toWirePostSummary: () => wire.toWirePostSummary(summary),
    toWireThreadPosts: () => wire.toWireThreadPosts(page),
    toWireThreadLines: () => wire.toWireThreadLines(page),
    toWireChunk: () => wire.toWireChunk({ ...shown, text: 'x', offset: 0, totalChars: 1, nextOffset: null }),
    toWireHit: () => wire.toWireHit({ ...shown, score: 1 }),
    toWireHitLine: () => wire.toWireHitLine({ ...shown, score: 1 }),
    toWireSearchPage: () => wire.toWireSearchPage(hits),
    toWireSearchLines: () => wire.toWireSearchLines(hits),
  };

  it.each(Object.entries(answers))('finds the post in %s', (_, answer) => {
    expect(postsShown(answer())).toEqual([{ thread_id: THREAD_ID, no: 1 }]);
  });

  it('is asked about every form of a post, a page of posts and a hit', () => {
    const forms = Object.keys(wire).filter((name) => /^toWire(?:Post|Thread[A-Z]|Chunk|Hit|Search)/.test(name));
    expect(forms.toSorted()).toEqual(Object.keys(answers).toSorted());
  });
});
