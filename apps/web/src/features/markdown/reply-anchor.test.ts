import type { Root } from 'mdast';
import { describe, expect, it } from 'vitest';
import { postElementID, postNoOfHash, remarkReplyAnchors, splitReplyRefs } from './reply-anchor';

const anchor = (no: number, raw: string) => ({ type: 'text', value: raw, data: { hName: 'a', hProperties: { href: `#res-${no}`, dataReplyNo: no } } });

describe('postElementID', () => {
  it('is res-N', () => {
    expect(postElementID(12)).toBe('res-12');
  });
});

describe('postNoOfHash', () => {
  it.each<[string, number | undefined]>([
    ['#res-12', 12],
    ['#res-1', 1],
    ['#res-1000', 1000],
    ['', undefined],
    ['#res-', undefined],
    ['#res-0', undefined],
    ['#res-1001', undefined],
    ['#res-12x', undefined],
    ['#xres-12', undefined],
    ['#a#res-12', undefined],
    ['#res-01', undefined],
    ['#thread-title', undefined],
  ])('%s is %s', (hash, no) => {
    expect(postNoOfHash(hash)).toBe(no);
  });
});

describe('splitReplyRefs', () => {
  it('keeps plain text as one run', () => {
    expect(splitReplyRefs('hello')).toEqual([{ kind: 'text', text: 'hello' }]);
  });

  it('returns nothing for empty text', () => {
    expect(splitReplyRefs('')).toEqual([]);
  });

  it('splits refs out of the text around them', () => {
    expect(splitReplyRefs('see >>12 and ＞＞3!')).toEqual([
      { kind: 'text', text: 'see ' },
      { kind: 'ref', no: 12, raw: '>>12' },
      { kind: 'text', text: ' and ' },
      { kind: 'ref', no: 3, raw: '＞＞3' },
      { kind: 'text', text: '!' },
    ]);
  });

  it('handles refs at both ends and side by side', () => {
    expect(splitReplyRefs('>>1>>2')).toEqual([
      { kind: 'ref', no: 1, raw: '>>1' },
      { kind: 'ref', no: 2, raw: '>>2' },
    ]);
  });

  it('keeps numbers outside 1..1000 as text', () => {
    expect(splitReplyRefs('>>0 >>1000 >>1001')).toEqual([
      { kind: 'text', text: '>>0 ' },
      { kind: 'ref', no: 1000, raw: '>>1000' },
      { kind: 'text', text: ' >>1001' },
    ]);
  });

  it('needs both > and a number', () => {
    expect(splitReplyRefs('>1 >> 2 >>x')).toEqual([{ kind: 'text', text: '>1 >> 2 >>x' }]);
  });
});

describe('remarkReplyAnchors', () => {
  const run = (tree: Root): Root => remarkReplyAnchors()(tree);

  it('turns refs in paragraph text into anchors', () => {
    const tree: Root = { type: 'root', children: [{ type: 'paragraph', children: [{ type: 'text', value: 'to >>5 ok' }] }] };
    expect(run(tree)).toEqual({
      type: 'root',
      children: [{ type: 'paragraph', children: [{ type: 'text', value: 'to ' }, anchor(5, '>>5'), { type: 'text', value: ' ok' }] }],
    });
  });

  it('reaches text nested in emphasis and lists', () => {
    const tree: Root = {
      type: 'root',
      children: [{ type: 'list', children: [{ type: 'listItem', children: [{ type: 'paragraph', children: [{ type: 'emphasis', children: [{ type: 'text', value: '>>7' }] }] }] }] }],
    };
    expect(run(tree)).toEqual({
      type: 'root',
      children: [{ type: 'list', children: [{ type: 'listItem', children: [{ type: 'paragraph', children: [{ type: 'emphasis', children: [anchor(7, '>>7')] }] }] }] }],
    });
  });

  it('leaves link text, inline code and code blocks alone', () => {
    const tree: Root = {
      type: 'root',
      children: [
        {
          type: 'paragraph',
          children: [
            { type: 'link', url: 'https://example.com', children: [{ type: 'text', value: '>>1' }] },
            { type: 'inlineCode', value: '>>2' },
          ],
        },
        { type: 'code', value: '>>3' },
        { type: 'paragraph', children: [{ type: 'linkReference', identifier: 'x', referenceType: 'full', children: [{ type: 'text', value: '>>4' }] }] },
      ],
    };
    expect(run(tree)).toEqual(tree);
  });
});
