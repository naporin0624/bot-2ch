import { describe, expect, it } from 'vitest';
import { embeddedTextsOf } from '../../packages/domain/src/embedding-text';
import { entriesOf, textsOf, VARIANTS } from './embedded-texts';
import type { Entry } from './embedded-texts';
import { LONG_QUERIES, LONG_REPLY_THREADS } from './long-replies';
import { LONGER_QUERIES, LONGER_REPLY_THREADS } from './longer-replies';
import { SEED_THREADS } from './seed';
import { EXTRA_QUERIES, SHORT_REPLY_THREADS } from './short-replies';

const reply: Entry = { id: 'pager#3', board: '開発', title: 'ページ送り', text: '>>2 賛成', answered: '今のほうが好き' };
const hmac = async (): Promise<Uint8Array> => new Uint8Array(32);

describe('textsOf', () => {
  it.each([
    ['bare', ['>>2 賛成']],
    ['title', ['ページ送り\n>>2 賛成']],
    ['board-title', ['開発 / ページ送り\n>>2 賛成']],
    ['title-reply', ['ページ送り\n今のほうが好き\n>>2 賛成']],
    ['board-title-reply', ['開発 / ページ送り\n今のほうが好き\n>>2 賛成']],
    ['bare and title-reply', ['>>2 賛成', 'ページ送り\n今のほうが好き\n>>2 賛成']],
  ] as const)('%s', (variant, texts) => {
    expect(textsOf(variant, reply)).toEqual(texts);
  });

  it('puts the context in front of every chunk', () => {
    const texts = textsOf('title', { ...reply, text: 'あ'.repeat(1500) });
    expect(texts).toHaveLength(2);
    expect(texts.every((text) => text.startsWith('ページ送り\n'))).toBe(true);
  });

  it('has the form the server embeds as `title`', () => {
    const long = { ...reply, text: 'あ'.repeat(1500) };
    expect(textsOf('title', long)).toEqual(embeddedTextsOf(long));
  });

  it('leaves the answered post out when there is none', () => {
    expect(VARIANTS.map((variant) => textsOf(variant, { ...reply, answered: undefined }).at(-1))).toEqual([
      '>>2 賛成',
      'ページ送り\n>>2 賛成',
      '開発 / ページ送り\n>>2 賛成',
      'ページ送り\n>>2 賛成',
      '開発 / ページ送り\n>>2 賛成',
      'ページ送り\n>>2 賛成',
    ]);
  });
});

describe('entriesOf', () => {
  it('gives a reply the start of the first earlier post it names', async () => {
    const thread = { key: 'x', board: 'dev', title: 'T', firstHoursAgo: 9, stepHours: 1 } as const;
    const entries = await entriesOf(
      [
        {
          ...thread,
          posts: [
            { by: 'ao', body: 'い'.repeat(150) },
            { by: 'momo', body: '>>9 >>1 はい' },
            { by: 'ao', body: '>>3 自分' },
          ],
        },
      ],
      hmac,
    );
    expect(entries.map(({ id, answered }) => [id, answered])).toEqual([
      ['x#1', undefined],
      ['x#2', 'い'.repeat(100)],
      ['x#3', undefined],
    ]);
  });
});

describe('the added threads', () => {
  it('have names of their own, and every wanted post exists', async () => {
    const threads = [...SEED_THREADS, ...SHORT_REPLY_THREADS, ...LONGER_REPLY_THREADS, ...LONG_REPLY_THREADS];
    const ids = (await entriesOf(threads, hmac)).map(({ id }) => id);
    expect(new Set(threads.map(({ key }) => key)).size).toBe(threads.length);
    expect([...EXTRA_QUERIES, ...LONGER_QUERIES, ...LONG_QUERIES].flatMap(({ wanted }) => wanted).filter((id) => !ids.includes(id))).toEqual([]);
  });
});
