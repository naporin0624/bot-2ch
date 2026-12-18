import { defaultSchema } from 'rehype-sanitize';
import { describe, expect, it } from 'vitest';
import { sanitizeSchema } from './sanitize-schema';

describe('sanitizeSchema', () => {
  it('allows the reply anchor attribute on links', () => {
    expect(sanitizeSchema.attributes?.['a']).toEqual([...(defaultSchema.attributes?.['a'] ?? []), 'dataReplyNo', 'dataMentionTrip']);
  });

  it('keeps the other attribute lists of the default schema', () => {
    expect(sanitizeSchema.attributes?.['img']).toEqual(defaultSchema.attributes?.['img']);
  });

  it('narrows link schemes to http, https and mailto', () => {
    expect(sanitizeSchema.protocols?.['href']).toEqual(['http', 'https', 'mailto']);
    expect(sanitizeSchema.protocols?.['cite']).toEqual(['http', 'https', 'mailto']);
    expect(sanitizeSchema.protocols?.['src']).toEqual(defaultSchema.protocols?.['src']);
  });

  it('drops tags a post does not need and keeps the GFM ones', () => {
    const tags = sanitizeSchema.tagNames ?? [];
    for (const dropped of ['details', 'summary', 'kbd', 'ruby', 'rp', 'rt', 'samp', 'var', 'dl', 'dt', 'dd', 'picture', 'source', 'b', 'i', 'strike', 's', 'tt', 'ins']) {
      expect(tags).not.toContain(dropped);
    }
    expect(tags).toEqual(expect.arrayContaining(['a', 'p', 'blockquote', 'pre', 'code', 'table', 'del', 'img', 'input', 'ul', 'ol', 'li']));
  });

  it('keeps the clobber prefix that keeps user ids away from res-N', () => {
    expect(sanitizeSchema.clobberPrefix).toBe('user-content-');
  });
});
