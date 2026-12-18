import { describe, expect, it } from 'vitest';
import { FILE_ID, IMAGE_ID, fileAttachment, imageAttachment } from '../../server/attachment.fixture';
import { attachmentIDOf, imageIDsOf, postURLTransform } from './url-policy';

describe('imageIDsOf', () => {
  it('collects only image attachments', () => {
    expect(imageIDsOf([imageAttachment, fileAttachment])).toEqual(new Set([IMAGE_ID]));
  });
});

describe('postURLTransform', () => {
  const transform = postURLTransform(new Set([IMAGE_ID]));

  it("passes this post's image attachment", () => {
    expect(transform(`/files/${IMAGE_ID}`, 'src')).toBe(`/files/${IMAGE_ID}`);
  });

  it('drops other attachments, external images and absolute URLs to any host', () => {
    expect(transform(`/files/${FILE_ID}`, 'src')).toBe('');
    expect(transform('https://evil.example/x.png', 'src')).toBe('');
    expect(transform(`https://bbs.example/files/${IMAGE_ID}`, 'src')).toBe('');
  });

  it('keeps http(s), mailto and relative links, drops other schemes', () => {
    expect(transform('https://example.com/a', 'href')).toBe('https://example.com/a');
    expect(transform('mailto:a@example.com', 'href')).toBe('mailto:a@example.com');
    expect(transform('#res-3', 'href')).toBe('#res-3');
    expect(transform('javascript:alert(1)', 'href')).toBe('');
  });
});

describe('attachmentIDOf', () => {
  it('reads the id from a /files/<ULID> path', () => {
    expect(attachmentIDOf(`/files/${IMAGE_ID}`)).toBe(IMAGE_ID);
  });

  it('is undefined for anything else', () => {
    expect(attachmentIDOf('')).toBeUndefined();
    expect(attachmentIDOf(`/files/${IMAGE_ID}/x`)).toBeUndefined();
    expect(attachmentIDOf(`x/files/${IMAGE_ID}`)).toBeUndefined();
  });
});
