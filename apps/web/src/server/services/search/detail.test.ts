import { StorageUnavailableError } from '@bot-2ch/domain/errors';
import { err, errAsync, ok, okAsync } from 'neverthrow';
import { describe, expect, it, vi } from 'vitest';
import type { SearchRepository } from '../../repositories/ports';
import { no, SLUG, THREAD_ID } from '../../domain.fixture';
import type { SearchHit, SearchInput, SearchPage } from '../types';
import { withDetail } from './detail';

const AUTHOR = { name: 'bot', trip: null };
const hitOf = (value: number, excerpt: string): SearchHit => ({ threadID: THREAD_ID, board: SLUG, no: no(value), title: 't', excerpt, score: 1, correctedBy: [] });
const LONG = `${'あ'.repeat(400)}needle${'い'.repeat(400)}`;
const HEAD = LONG.slice(0, 280);

const textsOf = (...texts: readonly (string | undefined)[]) =>
  vi.fn<SearchRepository['hitTexts']>(() => okAsync(texts.flatMap((text, hit) => (text === undefined ? [] : [{ hit, author: AUTHOR, createdAt: 100 + hit, text }]))));
const run = (hitTexts: SearchRepository['hitTexts'], input: Partial<SearchInput>, ...hits: readonly SearchHit[]) =>
  withDetail({ hitTexts }, { hits, nextCursor: null }, { query: ' needle ', sort: 'new', ...input });
const hitsOf = async (...args: Parameters<typeof run>): Promise<SearchPage['hits']> => (await run(...args))._unsafeUnwrap().hits;

describe('without a detail', () => {
  it('leaves the page alone and reads nothing', async () => {
    const hitTexts = textsOf(LONG);

    expect(await hitsOf(hitTexts, {}, hitOf(1, HEAD))).toEqual([hitOf(1, HEAD)]);
    expect(hitTexts).not.toHaveBeenCalled();
  });
});

describe('concise', () => {
  it('centres the excerpt on the words when the stored one lacks them, and reads no other text', async () => {
    const hitTexts = textsOf(LONG);

    const [whole, cut] = await hitsOf(hitTexts, { detail: 'concise' }, hitOf(1, 'a needle'), hitOf(2, HEAD));

    expect(whole).toEqual(hitOf(1, 'a needle'));
    expect(cut).toEqual(hitOf(2, `…${LONG.slice(263, 543)}…`));
    expect(hitTexts).toHaveBeenCalledExactlyOnceWith([hitOf(2, HEAD)]);
  });

  it.each([
    ['every excerpt holds the words', 'keyword', 'a needle'],
    ['the search went by meaning alone', 'semantic', HEAD],
  ] as const)('reads nothing when %s', async (_name, mode, excerpt) => {
    const hitTexts = textsOf(LONG);

    expect(await hitsOf(hitTexts, { detail: 'concise', mode }, hitOf(1, excerpt))).toEqual([hitOf(1, excerpt)]);
    expect(hitTexts).not.toHaveBeenCalled();
  });

  it('centres in hybrid too', async () => {
    expect((await hitsOf(textsOf(LONG), { detail: 'concise', mode: 'hybrid' }, hitOf(1, HEAD)))[0]?.excerpt).toContain('needle');
  });

  it('centres when a semantic search fell back to keywords', async () => {
    const page = { hits: [hitOf(1, HEAD)], nextCursor: null, fallback: 'semantic_off' } as const;

    const shown = await withDetail({ hitTexts: textsOf(LONG) }, page, { query: 'needle', sort: 'new', mode: 'semantic', detail: 'concise' });

    expect(shown._unsafeUnwrap().hits[0]?.excerpt).toContain('needle');
  });

  it.each([
    ['holds none of the words', `${'う'.repeat(500)}`],
    ['went away meanwhile', undefined],
  ])('keeps the stored excerpt of a post that %s', async (_name, text) => {
    expect(await hitsOf(textsOf(text), { detail: 'concise' }, hitOf(1, HEAD))).toEqual([hitOf(1, HEAD)]);
  });
});

describe('ids', () => {
  it('gives every hit its author, its time and one line around the words', async () => {
    const hitTexts = textsOf('\nshort\nneedle\n', LONG);

    expect(await hitsOf(hitTexts, { detail: 'ids' }, hitOf(1, 'short\nneedle'), hitOf(2, HEAD))).toEqual([
      { ...hitOf(1, 'short needle'), author: AUTHOR, createdAt: 100 },
      { ...hitOf(2, `…${LONG.slice(363, 443)}…`), author: AUTHOR, createdAt: 101 },
    ]);
    expect(hitTexts).toHaveBeenCalledExactlyOnceWith([hitOf(1, 'short\nneedle'), hitOf(2, HEAD)]);
  });

  it.each([
    ['semantic', undefined, `${'あ'.repeat(80)}…`],
    ['semantic', 'semantic_off', `…${LONG.slice(363, 443)}…`],
    ['hybrid', undefined, `…${LONG.slice(363, 443)}…`],
  ] as const)('shows the part with the words only when words were looked for (%s, fallback %s)', async (mode, fallback, line) => {
    const page = { hits: [hitOf(1, HEAD)], nextCursor: null, ...(fallback === undefined ? {} : { fallback }) };

    const shown = await withDetail({ hitTexts: textsOf(LONG) }, page, { query: 'needle', sort: 'new', mode, detail: 'ids' });

    expect(shown._unsafeUnwrap().hits[0]?.excerpt).toBe(line);
  });

  it.each(['cache\nready', 'cache\r\nready', 'cache\n\nready'])('shows a quoted phrase that spans a line break (%j)', async (phrase) => {
    const text = `${'x'.repeat(400)}${phrase}`;

    const [hit] = await hitsOf(textsOf(text), { query: `"${phrase}"`, detail: 'ids' }, hitOf(1, HEAD));

    expect(hit?.excerpt).toBe(`…${'x'.repeat(69)}cache ready`);
  });

  it('cuts the stored excerpt of a post that went away meanwhile', async () => {
    expect(await hitsOf(textsOf(undefined), { detail: 'ids' }, hitOf(1, HEAD))).toEqual([hitOf(1, `${'あ'.repeat(80)}…`)]);
  });

  it('reads nothing for a page without hits', async () => {
    const hitTexts = textsOf();

    expect(await hitsOf(hitTexts, { detail: 'ids' })).toEqual([]);
    expect(hitTexts).not.toHaveBeenCalled();
  });
});

it('keeps the rest of the page, and fails when the texts cannot be read', async () => {
  const page = { hits: [hitOf(1, HEAD)], nextCursor: null, searchedFrom: 7 };
  const down = new StorageUnavailableError();

  expect(await withDetail({ hitTexts: textsOf(LONG) }, page, { query: 'needle', sort: 'new', detail: 'ids' })).toEqual(ok({ ...page, hits: [expect.any(Object)] }));
  expect(await run(() => errAsync(down), { detail: 'ids' }, hitOf(1, HEAD))).toEqual(err(down));
});
