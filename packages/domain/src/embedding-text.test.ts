import { describe, expect, it } from 'vitest';
import { allVectorIDsOf, CHUNK_CHARS, chunksOf, EMBED_TEXT_CHARS, embeddedTextsOf, MAX_CHUNKS, postOfVectorID, vectorIDOf } from './embedding-text';
import type { PostNo, ThreadID } from './model';

const POST = { threadID: '01JFZ8Y3X5K7M9N0P1Q2R3S4TA' as ThreadID, no: 1000 as PostNo };

describe('chunksOf', () => {
  it.each([
    ['', []],
    [' \n ', []],
    [' 短い ', ['短い']],
    ['a'.repeat(1024), ['a'.repeat(1024)]],
    ['a'.repeat(1025), ['a'.repeat(1024), 'a']],
    // Code points, not UTF-16 units.
    ['😀'.repeat(1024), ['😀'.repeat(1024)]],
  ])('case %#', (text, chunks) => {
    expect(chunksOf(text)).toEqual(chunks);
  });

  it.each(['\n', '。', '！', '？'])('ends a chunk at the last %j near its limit', (end) => {
    const first = `${'a'.repeat(800)}${end}${'b'.repeat(100)}${end}`;
    expect(chunksOf(`${first}${'c'.repeat(900)}`)).toEqual([first.trim(), 'c'.repeat(900)]);
  });

  it('takes a break exactly 256 characters before the limit, and none further away', () => {
    expect(chunksOf(`${'a'.repeat(768)}。${'b'.repeat(300)}`)).toEqual([`${'a'.repeat(768)}。`, 'b'.repeat(300)]);
    expect(chunksOf(`${'a'.repeat(767)}。${'b'.repeat(300)}`)).toEqual([`${'a'.repeat(767)}。${'b'.repeat(256)}`, 'b'.repeat(44)]);
  });

  it('does not cut a text that fits at its last sentence end', () => {
    expect(chunksOf(`${'a'.repeat(1000)}。b`)).toEqual([`${'a'.repeat(1000)}。b`]);
  });

  it('drops a chunk of spaces', () => {
    expect(chunksOf(`${'a'.repeat(1024)}${' '.repeat(1024)}b`)).toEqual(['a'.repeat(1024), 'b']);
  });

  it('reads the first 8192 characters and gives at most 8 chunks', () => {
    expect(chunksOf('a'.repeat(9000))).toEqual(Array.from({ length: 8 }, () => 'a'.repeat(1024)));
    expect(chunksOf(`${'a'.repeat(799)}。`.repeat(20))).toHaveLength(8);
    expect(chunksOf(`${'a'.repeat(8191)}xy`).at(-1)).toBe(`${'a'.repeat(1023)}x`);
    expect([EMBED_TEXT_CHARS, CHUNK_CHARS, MAX_CHUNKS]).toEqual([8192, 1024, 8]);
  });
});

it('reads no character past the first 8192, even when a blank chunk left room', () => {
  expect(chunksOf(`${' '.repeat(1024)}${'a'.repeat(8192)}`)).toHaveLength(7);
});

it('keeps a text of exactly one chunk whole, whatever sentence ends it has', () => {
  const text = `${'a'.repeat(999)}。${'b'.repeat(24)}`;
  expect(chunksOf(text)).toEqual([text]);
});

describe('vector ids', () => {
  it('name the thread, the post and the chunk, within the 64 bytes of Vectorize', () => {
    expect(vectorIDOf(POST, 7)).toBe('01JFZ8Y3X5K7M9N0P1Q2R3S4TA:1000:7');
    expect(vectorIDOf(POST, 7).length).toBeLessThanOrEqual(64);
    expect(allVectorIDsOf(POST)).toEqual([0, 1, 2, 3, 4, 5, 6, 7].map((chunk) => vectorIDOf(POST, chunk)));
  });

  it('lead back to the post', () => {
    expect(allVectorIDsOf(POST).map(postOfVectorID)).toEqual(Array.from({ length: 8 }, () => POST));
  });

  it.each(['', 'x', `${POST.threadID}:0:0`, `${POST.threadID}:1`, `${POST.threadID}:1:10`, `${POST.threadID}:10000:0`, `x${POST.threadID}:1:0`, `${POST.threadID}:1:0:`])('refuses %j', (id) => {
    expect(postOfVectorID(id)).toBeUndefined();
  });
});

describe('embeddedTextsOf', () => {
  it('puts the thread title on a line of its own in front of every chunk', () => {
    expect(embeddedTextsOf({ title: 'ページ送り', text: '>>2 賛成' })).toEqual(['ページ送り\n>>2 賛成']);
    expect(embeddedTextsOf({ title: 't', text: 'a'.repeat(1025) })).toEqual([`t\n${'a'.repeat(1024)}`, 't\na']);
  });

  it('gives none for a blank post: a title alone would be found instead of a post', () => {
    expect(embeddedTextsOf({ title: 't', text: ' \n ' })).toEqual([]);
  });
});
