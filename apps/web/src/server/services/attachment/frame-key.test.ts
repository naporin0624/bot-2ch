import { describe, expect, it } from 'vitest';
import { frameKey, ownedKeys, parentOf } from './frame-key';

const ID = '01MA6Q9GQJRJ4KDGB39JM0CJBN';
const KEY = `files/${ID}`;

describe('frameKey', () => {
  it('puts the frame sheet under the attachment key', () => {
    expect(frameKey(KEY)).toBe(`files/${ID}/frames/0.jpg`);
  });
});

describe('parentOf', () => {
  it('maps a frame key to its attachment key', () => {
    expect(parentOf(frameKey(KEY))).toEqual({ kind: 'frame', parent: KEY });
  });

  it('keeps an attachment key as it is', () => {
    expect(parentOf(KEY)).toEqual({ kind: 'object', parent: KEY });
  });

  it('does not take a key that ends at /frames/ (no sheet name) for a frame', () => {
    expect(parentOf(`files/${ID}/frames/`)).toEqual({ kind: 'object', parent: `files/${ID}/frames/` });
  });

  it('does not take a key that only contains /frames/ elsewhere for a frame', () => {
    expect(parentOf(`files/${ID}x/frames`)).toEqual({ kind: 'object', parent: `files/${ID}x/frames` });
  });
});

describe('ownedKeys', () => {
  const live = { r2Key: KEY, objectDeletedAt: null };
  const gone = { r2Key: KEY, objectDeletedAt: 5 };

  it('owns an attachment key whose row exists, whatever its object state', () => {
    expect(ownedKeys([KEY], [live])).toEqual(new Set([KEY]));
    expect(ownedKeys([KEY], [gone])).toEqual(new Set([KEY]));
  });

  it('owns a frame key only while its attachment object is not deleted', () => {
    expect(ownedKeys([frameKey(KEY)], [live])).toEqual(new Set([frameKey(KEY)]));
    expect(ownedKeys([frameKey(KEY)], [gone])).toEqual(new Set());
  });

  it('owns nothing without a row', () => {
    expect(ownedKeys([KEY, frameKey(KEY)], [])).toEqual(new Set());
  });
});
