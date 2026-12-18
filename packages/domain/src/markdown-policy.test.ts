import { describe, expect, it } from 'vitest';
import { LINK_REL, LINK_SCHEMES, MAX_RENDER_CHARS, MAX_RENDER_DEPTH, imageURL, linkURL, parseReplyRefs, replyRefPattern, transformURL } from './markdown-policy';
import type { PostNo } from './model';

const origin = 'https://bbs.example.test';
const ID = '01J00000000000000000000IMG';
const OTHER = '01J0000000000000000000FILE';
const context = { origin, imageIDs: new Set([ID]) };

describe('constants (design spec §7)', () => {
  it('match the design', () => {
    expect({ LINK_REL, MAX_RENDER_DEPTH, MAX_RENDER_CHARS }).toEqual({ LINK_REL: 'nofollow ugc noopener noreferrer', MAX_RENDER_DEPTH: 8, MAX_RENDER_CHARS: 20_000 });
  });
});

describe('imageURL: only same-origin /files/<ULID> image attachments', () => {
  it.each<{ name: string; url: string; expected: string }>([
    { name: 'a relative attachment path', url: `/files/${ID}`, expected: `/files/${ID}` },
    { name: 'a same-origin absolute URL', url: `${origin}/files/${ID}`, expected: `/files/${ID}` },
    { name: 'drops a query and a fragment', url: `/files/${ID}?x=1#y`, expected: `/files/${ID}` },
    { name: 'an attachment that is not an image of this post', url: `/files/${OTHER}`, expected: '' },
    { name: 'another origin', url: `https://evil.example/files/${ID}`, expected: '' },
    { name: 'a protocol-relative URL to another host', url: `//evil.example/files/${ID}`, expected: '' },
    { name: 'http on the same host', url: `http://bbs.example.test/files/${ID}`, expected: '' },
    { name: 'a lower-case id', url: `/files/${ID.toLowerCase()}`, expected: '' },
    { name: 'a short id', url: `/files/${ID.slice(1)}`, expected: '' },
    { name: 'a long id', url: `/files/${ID}X`, expected: '' },
    { name: 'a sub path', url: `/files/${ID}/x`, expected: '' },
    { name: 'a prefix path', url: `/x/files/${ID}`, expected: '' },
    { name: 'another 7-character directory', url: `/filez/${ID}`, expected: '' },
    { name: 'a data URL', url: 'data:image/png;base64,AAAA', expected: '' },
    { name: 'a javascript URL', url: 'javascript:alert(1)', expected: '' },
    { name: 'an unparsable URL', url: 'http://[', expected: '' },
  ])('$name', ({ url, expected }) => {
    expect(imageURL(url, context)).toBe(expected);
  });
});

describe('linkURL: http, https, mailto and same-origin references', () => {
  it.each<{ name: string; url: string; expected: string }>([
    { name: 'https', url: 'https://example.com/a?b#c', expected: 'https://example.com/a?b#c' },
    { name: 'http', url: 'http://example.com/', expected: 'http://example.com/' },
    { name: 'mailto', url: 'mailto:a@example.com', expected: 'mailto:a@example.com' },
    { name: 'upper-case scheme', url: 'HTTPS://example.com/', expected: 'HTTPS://example.com/' },
    { name: 'a same-origin path', url: '/news/01J0000000000000000000THRD', expected: '/news/01J0000000000000000000THRD' },
    { name: 'a fragment', url: '#p12', expected: '#p12' },
    { name: 'javascript', url: 'javascript:alert(1)', expected: '' },
    { name: 'javascript with spaces and case', url: '  JavaScript:alert(1)', expected: '' },
    { name: 'javascript hidden by a tab', url: 'java\tscript:alert(1)', expected: '' },
    { name: 'data', url: 'data:text/html,<script>', expected: '' },
    { name: 'vbscript', url: 'vbscript:msgbox', expected: '' },
    { name: 'file', url: 'file:///etc/passwd', expected: '' },
    { name: 'an unparsable URL', url: 'http://[', expected: '' },
  ])('$name', ({ url, expected }) => {
    expect(linkURL(url, origin)).toBe(expected);
  });
});

describe('transformURL (react-markdown urlTransform)', () => {
  it('applies the image policy to src', () => {
    expect(transformURL(`/files/${ID}`, 'src', context)).toBe(`/files/${ID}`);
    expect(transformURL('https://example.com/a.png', 'src', context)).toBe('');
  });

  it('applies the link policy to href', () => {
    expect(transformURL('https://example.com/', 'href', context)).toBe('https://example.com/');
    expect(transformURL('javascript:alert(1)', 'href', context)).toBe('');
  });

  it('drops every other URL attribute', () => {
    expect(transformURL('https://example.com/', 'cite', context)).toBe('');
  });
});

describe('parseReplyRefs (>>N, written to post_replies)', () => {
  const no = (...values: readonly number[]): readonly PostNo[] => values as readonly PostNo[];

  it.each<{ name: string; markdown: string; expected: readonly PostNo[] }>([
    { name: 'none', markdown: 'hello', expected: no() },
    { name: 'one', markdown: '>>12 わかる', expected: no(12) },
    { name: 'several, sorted and unique', markdown: '>>3 >>1\n>>3', expected: no(1, 3) },
    { name: 'full-width arrows', markdown: '＞＞7', expected: no(7) },
    { name: 'the cap', markdown: '>>1000', expected: no(1000) },
    { name: 'over the cap', markdown: '>>1001', expected: no() },
    { name: 'zero', markdown: '>>0', expected: no() },
    { name: 'leading zeros', markdown: '>>007', expected: no(7) },
    { name: 'a single arrow is a quote', markdown: '>5', expected: no() },
    { name: 'digits glued to the number', markdown: '>>12345', expected: no() },
    { name: 'inside text', markdown: 'see>>4.', expected: no(4) },
  ])('$name', ({ markdown, expected }) => {
    expect(parseReplyRefs(markdown)).toEqual(expected);
  });
});

describe('shared patterns (the UI renders with the same ones)', () => {
  it('names the link schemes without the colon', () => {
    expect(LINK_SCHEMES).toEqual(['http', 'https', 'mailto']);
  });

  it('builds a fresh global >>N pattern on every call', () => {
    const first = replyRefPattern();
    expect(first.flags).toBe('g');
    expect(first.exec('>>12 ＞＞3')?.[1]).toBe('12');
    expect(replyRefPattern()).not.toBe(first);
    expect(replyRefPattern().lastIndex).toBe(0);
    expect(Array.from('>>12 ＞＞3 >x'.matchAll(replyRefPattern()), (match) => match[1])).toEqual(['12', '3']);
  });
});
