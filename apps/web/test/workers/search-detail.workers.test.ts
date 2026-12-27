import { env } from 'cloudflare:workers';
import { beforeEach, describe, expect, it } from 'vitest';
import { createBoardRepository } from '../../src/server/repositories/boards';
import type { DB } from '../../src/server/repositories/d1';
import { createSearchRepository } from '../../src/server/repositories/search';
import { createSearchService } from '../../src/server/services/search';
import type { SearchInput, SearchPage } from '../../src/server/services/types';
import { countingRoundTrips } from './round-trips';
import { NOW, resetDB, seedBoard, seedThread, THREAD } from './seed';

// What `detail` adds to a page of hits, on D1.

const LONG = `${'あ'.repeat(400)}needle${'い'.repeat(400)}`;

const seedPosts = async (texts: readonly string[]) => {
  const insert = env.DB.prepare(
    "INSERT INTO posts (thread_id, no, seq, author_name, principal, body_inline, body_chars, text_chars, excerpt, created_at) VALUES (?1, ?2, ?2, 'bot', 'alice', ?3, ?4, ?4, ?5, ?6)",
  );
  await env.DB.batch(texts.map((text, index) => insert.bind(THREAD, index + 1, text, text.length, text.slice(0, 280), NOW + index)));
};

const searchOn = async (input: Partial<SearchInput>): Promise<{ readonly page: SearchPage; readonly trips: number }> => {
  const { db: counted, trips } = countingRoundTrips(db);
  const service = createSearchService({ boards: createBoardRepository(counted), search: createSearchRepository(counted), index: undefined, now: () => NOW });
  const page = (await service.search({ query: 'needle', sort: 'old', ...input }))._unsafeUnwrap();
  return { page, trips: trips().length };
};

let db: DB;

beforeEach(async () => {
  db = await resetDB();
  await seedBoard();
  await seedThread(THREAD);
});

describe('search with a detail', () => {
  it('centres an excerpt that lacks the word, for one statement', async () => {
    await seedPosts(['a needle', LONG]);

    const plain = await searchOn({});
    const concise = await searchOn({ detail: 'concise' });

    expect(plain.page.hits.map(({ excerpt }) => excerpt)).toEqual(['a needle', LONG.slice(0, 280)]);
    expect(concise.page.hits.map(({ excerpt }) => excerpt)).toEqual(['a needle', `…${LONG.slice(263, 543)}…`]);
    expect(concise.trips).toBe(plain.trips + 1);
  });

  it('costs nothing when every excerpt holds the word', async () => {
    await seedPosts(['a needle', 'needle too']);

    expect(await searchOn({ detail: 'concise' })).toEqual(await searchOn({}));
  });

  it('gives a line, the author and the time of each hit, and pages like the plain search', async () => {
    await seedPosts(['a\nneedle', LONG, 'needle three']);

    const first = await searchOn({ detail: 'ids', limit: 2 });
    const second = await searchOn({ detail: 'ids', limit: 2, cursor: first.page.nextCursor ?? undefined });

    expect(first.page.hits.map(({ no, excerpt, author, createdAt }) => [no, excerpt, author, createdAt])).toEqual([
      [1, 'a needle', { name: 'bot', trip: null }, NOW],
      [2, `…${LONG.slice(363, 443)}…`, { name: 'bot', trip: null }, NOW + 1],
    ]);
    expect(second.page.hits.map(({ no }) => no)).toEqual([3]);
    expect(first.page.nextCursor).toBe((await searchOn({ limit: 2 })).page.nextCursor);
  });

  it('folds hits that start alike, though each has the word elsewhere', async () => {
    await seedPosts([LONG, `${'あ'.repeat(350)}needle${'う'.repeat(400)}`]);

    const { page } = await searchOn({ detail: 'concise', groupSimilar: true });

    expect(page.hits.map(({ no, similar }) => [no, similar])).toEqual([[1, [2]]]);
  });
});
