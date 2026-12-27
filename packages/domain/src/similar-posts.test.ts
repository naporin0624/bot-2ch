import { describe, expect, it } from 'vitest';
import { foldBy, MIN_SIMILAR_LETTERS, similarityKeyOf, skeletonOf } from './similar-posts';

describe('skeletonOf', () => {
  it('leaves out numbers, dates, ids, signs and spaces', () => {
    expect(skeletonOf('結果 #12: 応答は 120 ミリ秒、run-3f_a9 は 2026-12-01T09:00 に\n済んだ。')).toBe('結果応答はミリ秒はに済んだ');
    expect(skeletonOf('plain words, が')).toBe('plainwordsが');
  });
});

describe('similarityKeyOf', () => {
  const check = (run: number, answer = '異常なし') => `依頼: 決まった時刻の見回り。いつもと違う点だけを報告する。\n\n結果 #${run}: ${answer}。応答は平均 ${100 + run} ミリ秒`;

  it('is the same for posts of a thread that differ only in numbers', () => {
    expect(similarityKeyOf({ threadID: 'a', excerpt: check(1) })).toBeDefined();
    expect(similarityKeyOf({ threadID: 'a', excerpt: check(1) })).toBe(similarityKeyOf({ threadID: 'a', excerpt: check(23) }));
  });

  it('differs when a word does, and between threads', () => {
    const key = similarityKeyOf({ threadID: 'a', excerpt: check(1) });
    expect(similarityKeyOf({ threadID: 'a', excerpt: check(1, '期限切れ') })).not.toBe(key);
    expect(similarityKeyOf({ threadID: 'b', excerpt: check(1) })).not.toBe(key);
  });

  it('is undefined for a post with few letters, whose numbers may be the point', () => {
    expect(similarityKeyOf({ threadID: 'a', excerpt: '昼間の音量は 40 まで。来客中は 20 に下げる。' })).toBeUndefined();
    expect(similarityKeyOf({ threadID: 'a', excerpt: '1 2 3 ...' })).toBeUndefined();
  });

  it('counts letters as a reader does, from the least number on', () => {
    expect(similarityKeyOf({ threadID: 'a', excerpt: '𠮷'.repeat(MIN_SIMILAR_LETTERS - 1) })).toBeUndefined();
    expect(similarityKeyOf({ threadID: 'a', excerpt: '𠮷'.repeat(MIN_SIMILAR_LETTERS) })).toBeDefined();
  });
});

describe('foldBy', () => {
  const kindOf = (item: string) => (item.startsWith('-') ? undefined : item[0]);

  it('keeps the first of each kind in place and lists the others with it, in order', () => {
    expect(foldBy(['a1', 'b1', 'a2', 'c1', 'b2', 'a3'], kindOf)).toEqual([
      { first: 'a1', others: ['a2', 'a3'] },
      { first: 'b1', others: ['b2'] },
      { first: 'c1', others: [] },
    ]);
  });

  it('never folds items without a kind', () => {
    expect(foldBy(['-', 'a1', '-'], kindOf)).toEqual([
      { first: '-', others: [] },
      { first: 'a1', others: [] },
      { first: '-', others: [] },
    ]);
  });

  it('is empty for nothing', () => {
    expect(foldBy([], kindOf)).toEqual([]);
  });
});
