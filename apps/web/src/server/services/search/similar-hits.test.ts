import { okAsync } from 'neverthrow';
import type { PostNo, SearchCursor, ThreadID } from '@bot-2ch/domain/model';
import { describe, expect, it, vi } from 'vitest';
import type { SearchRepository, SearchRow, SemanticIndex } from '../../repositories/ports';
import { fakeBoards, NOW, OTHER_ID, SLUG, THREAD_ID } from '../write.fixture';
import type { SearchHit, SearchInput, SearchPage } from '../types';
import { createSearchService } from './index';

// Near-identical posts as one hit (specs/similar-hits.qnt).

const CHECK = '決まった時刻の見回りです。いつもと違う点だけを報告します。';
const TALK = '夜の献立を相談しています。冷蔵庫に白菜が残っています。';
const WALK = '朝の散歩の道順を書いておきます。川沿いを北へ歩きます。';

const row = (seq: number, text: string, threadID: ThreadID = THREAD_ID): SearchRow => ({
  seq,
  threadID,
  board: SLUG,
  no: seq as PostNo,
  title: 't',
  excerpt: `${text} #${seq}`,
  score: 0,
  ceiling: 0,
  correctedBy: [],
});

/** A board of `rows`, the newest first by keyword and the nearest first by meaning; `drop` deletes one. */
const boardOf = (all: readonly SearchRow[]) => {
  const deleted = new Set<number>();
  const live = () => all.filter(({ seq }) => !deleted.has(seq));
  const search = {
    fullText: vi.fn<SearchRepository['fullText']>((_match, _filter, { after, limit }) =>
      okAsync({
        rows: live()
          .filter(({ seq }) => after === undefined || seq < after.seq)
          .toSorted((a, b) => b.seq - a.seq)
          .slice(0, limit),
        unchecked: null,
        stopped: null,
      }),
    ),
    substring: vi.fn<SearchRepository['substring']>(),
    scanStart: vi.fn<SearchRepository['scanStart']>(),
    recentStart: vi.fn<SearchRepository['recentStart']>(),
    oldest: vi.fn<SearchRepository['oldest']>(),
    fullTextStart: vi.fn<SearchRepository['fullTextStart']>(),
    substringStart: vi.fn<SearchRepository['substringStart']>(),
    candidates: vi.fn<SearchRepository['candidates']>((wanted) =>
      okAsync(live().filter(({ seq, threadID, no }) => (wanted.kind === 'seqs' ? wanted.seqs.includes(seq) : wanted.posts.some((post) => post.threadID === threadID && post.no === no)))),
    ),
    hitTexts: vi.fn<SearchRepository['hitTexts']>(() => okAsync([])),
    neighbours: vi.fn<SearchRepository['neighbours']>((hits) =>
      okAsync(hits.map(({ no }, hit) => ({ hit, post: { no: (no + 100) as PostNo, author: { name: 'a', trip: null }, excerpt: 'near', createdAt: 1 } }))),
    ),
  };
  const index = {
    embed: vi.fn<SemanticIndex['embed']>(() => okAsync([[1]])),
    upsert: vi.fn<SemanticIndex['upsert']>(),
    remove: vi.fn<SemanticIndex['remove']>(),
    nearest: vi.fn<SemanticIndex['nearest']>(() => okAsync(live().map(({ threadID, no }) => ({ id: `${threadID}:${no}:0`, similarity: 1 - no / 100 })))),
  };
  return { drop: (seq: number) => deleted.add(seq), search, service: createSearchService({ boards: fakeBoards(), search, index, now: () => NOW }) };
};

type Board = ReturnType<typeof boardOf>;

const semantic: SearchInput = { query: '見回りの', mode: 'semantic', sort: 'relevance', groupSimilar: true };
const keyword: SearchInput = { query: '見回りの', sort: 'new', groupSimilar: true };

const shown = ({ hits }: SearchPage) => hits.map(({ no, similar }) => (similar === undefined ? [no] : [no, similar]));

const pageOf = async ({ service }: Board, input: SearchInput): Promise<SearchPage> => (await service.search(input))._unsafeUnwrap();

/** Every page to the end; `between` runs before each page after the first. */
const pagesOf = async (board: Board, input: SearchInput, between: () => void = () => undefined, cursor?: SearchCursor): Promise<readonly SearchPage[]> => {
  const page = await pageOf(board, { ...input, cursor });
  if (page.nextCursor === null) return [page];
  between();
  return [page, ...(await pagesOf(board, input, between, page.nextCursor))];
};

const named = (hits: readonly SearchHit[]): readonly number[] => hits.flatMap(({ no, similar = [] }) => [no, ...similar]);

const mixed = [row(1, CHECK), row(2, TALK), row(3, CHECK), row(4, WALK), row(5, CHECK), row(6, TALK)];

describe('semantic', () => {
  it('shows the best of each kind, names the others, and fills the page with other kinds', async () => {
    const pages = await pagesOf(boardOf(mixed), { ...semantic, limit: 2 });

    expect(pages.map(shown)).toEqual([
      [
        [1, [3, 5]],
        [2, [6]],
      ],
      [[4]],
    ]);
  });

  it('starts a kind at its first post by the sort asked for', async () => {
    expect(shown(await pageOf(boardOf(mixed), { ...semantic, sort: 'new' }))).toEqual([[6, [2]], [5, [3, 1]], [4]]);
  });

  it('shows a kind whose first post was deleted by the next one', async () => {
    const board = boardOf([row(1, WALK), row(2, CHECK), row(3, CHECK), row(4, CHECK)]);

    expect((await pagesOf(board, { ...semantic, limit: 1 }, () => board.drop(2))).map(shown)).toEqual([[[1]], [[3, [4]]]]);
  });

  it('keeps posts of two threads apart: a number alone would not say where', async () => {
    expect(shown(await pageOf(boardOf([row(1, CHECK), row(2, CHECK, OTHER_ID)]), semantic))).toEqual([[1], [2]]);
  });

  it('reads the posts around the hits alone', async () => {
    const board = boardOf(mixed);

    const { hits } = await pageOf(board, { ...semantic, context: 1 });

    expect(hits.map(({ no, context }) => [no, context?.map((post) => post.no)])).toEqual([
      [1, [101]],
      [2, [102]],
      [4, [104]],
    ]);
    expect(board.search.neighbours).toHaveBeenCalledOnce();
  });
});

describe('keyword', () => {
  it('folds the rows of a page, leaves the page as short as that, and goes on after its last row', async () => {
    const board = boardOf([...mixed, row(7, TALK)]);

    // The rows of the pages: 7 6 5 | 4 3 2 | 1. Post 4 only says that another page follows.
    expect((await pagesOf(board, { ...keyword, limit: 3 })).map(shown)).toEqual([[[7, [6]], [5]], [[4], [3], [2]], [[1]]]);
  });

  it('reads as many rows as without folding', async () => {
    const board = boardOf(mixed);

    const folded = await pageOf(board, { ...keyword, limit: 4 });
    const whole = await pageOf(board, { ...keyword, groupSimilar: undefined, limit: 4 });

    expect(folded.nextCursor).toBe(whole.nextCursor);
    expect(board.search.fullText.mock.calls[0]).toEqual(board.search.fullText.mock.calls[1]);
  });
});

it.each([semantic, { ...semantic, mode: 'hybrid' } as const, keyword])('leaves every post a hit of its own unless asked to fold: $mode', async (input) => {
  const { hits } = await pageOf(boardOf(mixed), { ...input, groupSimilar: undefined });

  expect(hits).toHaveLength(mixed.length);
  expect(hits.filter((hit) => 'similar' in hit)).toEqual([]);
});

/** Whole numbers below `below`, the same for the same seed. */
const randomOf = (seed: number) => {
  let state = seed;
  return (below: number): number => {
    state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
    return Math.floor((state / 2_147_483_648) * below);
  };
};

describe.each([semantic, { ...semantic, mode: 'hybrid' } as const, { ...semantic, sort: 'old' } as const, keyword])('every page of $mode by $sort', (input) => {
  it.each(Array.from({ length: 40 }, (_, seed) => seed))('names each post once, whatever is alike, however long the page and whatever is deleted meanwhile (%i)', async (seed) => {
    const random = randomOf(seed + 1);
    const texts = [CHECK, TALK, WALK, '短い'];
    const rows = Array.from({ length: 1 + random(12) }, (_, index) => row(index + 1, texts[random(texts.length)] ?? '', random(4) === 0 ? OTHER_ID : THREAD_ID));
    const board = boardOf(rows);
    const dropped = new Set<number>();
    const dropOne = () => {
      const no = 1 + random(rows.length * 2);
      dropped.add(no);
      board.drop(no);
    };

    const seen = named((await pagesOf(board, { ...input, limit: 1 + random(4) }, dropOne)).flatMap(({ hits }) => hits));

    expect(new Set(seen).size).toBe(seen.length);
    expect(rows.map(({ no }) => Number(no)).filter((no) => !dropped.has(no) && !seen.includes(no))).toEqual([]);
  });
});
