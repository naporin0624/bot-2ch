import { beforeEach, describe, expect, it } from 'vitest';
import type { DatabaseSync } from 'node:sqlite';
import type { SearchAfter } from '@bot-2ch/domain/cursor';
import type { BoardSlug, PostNo, ThreadID, Trip } from '@bot-2ch/domain/model';
import type { SearchFilter, SearchPageQuery } from './ports';
import { candidatesSQL, candidateStartSQL, fullTextSource, hasURL, OLDEST_SQL, recentStartSQL, scanStartSQL, searchSQL, substringSource, uncheckedSQL } from './search-sql';
import { migratedSQLite, rowsOf, seedBoard, seedPost, seedPostAttachment, seedThread } from './sqlite.fixture';
import type { PostSeed } from './sqlite.fixture';

type Hit = {
  readonly seq: number;
  readonly thread_id: string;
  readonly board_slug: string;
  readonly no: number;
  readonly title: string;
  readonly excerpt: string;
  readonly score: number;
  readonly ceiling: number;
  readonly stopped_at: null;
};

const TRIP = 'AbCdEfGh_-' as Trip;
/** The steps of a plan that read a table, in order, without the lists of what is excluded. */
const tablesRead = (plan: string): readonly string[] => plan.split('\n').filter((step) => /^(SCAN|SEARCH) (?!json_each)/.test(step));
const EXCLUDED: SearchFilter = { excludeBoards: ['misc' as BoardSlug], excludeTrips: ['zzzzzzzzzz' as Trip] };
let db: DatabaseSync;

/** The score the SQL computes, in JS: BM25's tf part, k1 = 1.2, b = 0.75, average length 1000. */
const expectedScore = (text: string, needle: string): number => {
  const occurrences = text.toLowerCase().split(needle.toLowerCase()).length - 1;
  return Math.trunc((1_000_000 * occurrences * 2.2) / (occurrences + 1.2 * (0.25 + (0.75 * text.length) / 1000)));
};

const TEXTS: Readonly<Record<number, string>> = { 1: 'I like my Cat', 2: 'cat CAT cat cat', 3: `the cat once ${'filler '.repeat(40)}`, 4: 'dogs only', 5: 'cat', 6: 'cat by the dead' };

beforeEach(() => {
  db = migratedSQLite();
  seedBoard(db, { slug: 'news', createdAt: 0 });
  seedBoard(db, { slug: 'misc', createdAt: 0 });
  seedThread(db, { id: 'T', board: 'news', title: 'tt', createdAt: 0, lastPostedAt: 0 });
  seedThread(db, { id: 'U', board: 'misc', title: 'uu', createdAt: 0, lastPostedAt: 0 });
  seedPost(db, { thread: 'T', no: 1, seq: 1, text: TEXTS[1] ?? '', createdAt: 10 });
  seedPost(db, { thread: 'U', no: 1, seq: 2, text: TEXTS[2] ?? '', name: 'bot', trip: TRIP, createdAt: 20 });
  seedPost(db, { thread: 'T', no: 2, seq: 3, text: TEXTS[3] ?? '', name: 'bot', createdAt: 30 });
  seedPost(db, { thread: 'U', no: 2, seq: 4, text: TEXTS[4] ?? '', createdAt: 40 });
  seedPost(db, { thread: 'T', no: 3, seq: 5, text: TEXTS[5] ?? '', trip: TRIP, createdAt: 50 });
  seedPost(db, { thread: 'T', no: 4, seq: 6, text: TEXTS[6] ?? '', createdAt: 60, deletedAt: 61 });
  seedPostAttachment(db, { thread: 'T', no: 1, id: 'A1' });
  seedPostAttachment(db, { thread: 'U', no: 1, id: 'A2' });
});

const fullText = (filter: SearchFilter = {}) => fullTextSource({ words: ['cat'] }, filter);
const substring = (filter: SearchFilter = {}, since = 0) => substringSource({ patterns: ['%cat%'], words: ['cat'], since }, filter);
const page = (query: Partial<SearchPageQuery> & Pick<SearchPageQuery, 'sort'>): SearchPageQuery => ({ limit: 10, window: 1000, checked: 2000, ...query });
const seqs = (source: ReturnType<typeof fullText>, query: SearchPageQuery) => rowsOf<Hit>(db, searchSQL(source, query)).map((hit) => hit.seq);

describe.each([
  ['full text', fullText],
  ['substring', substring],
] as const)('searchSQL over %s', (_name, source) => {
  it.each([
    ['new', [5, 3, 2, 1]],
    ['old', [1, 2, 3, 5]],
  ] as const)('orders %s by seq, live posts only', (sort, expected) => {
    expect(seqs(source(), page({ sort }))).toEqual(expected);
  });

  it.each([
    ['new', 3, [2, 1]],
    ['old', 2, [3, 5]],
  ] as const)('continues %s strictly after seq %d, up to the limit', (sort, seq, expected) => {
    expect(seqs(source(), page({ sort, after: { kind: 'seq', seq }, limit: 2 }))).toEqual(expected);
    expect(seqs(source(), page({ sort, limit: 1 }))).toHaveLength(1);
  });

  it('returns the hit, its score and no ceiling for a date sort', () => {
    expect(rowsOf<Hit>(db, searchSQL(source(), page({ sort: 'new', limit: 1 })))).toEqual([
      { seq: 5, thread_id: 'T', board_slug: 'news', no: 3, title: 'tt', excerpt: 'cat', score: expectedScore('cat', 'cat'), ceiling: 0, stopped_at: null },
    ]);
  });

  it('ranks by a score of the text alone, denser first, ties by newer seq', () => {
    const hits = rowsOf<Hit>(db, searchSQL(source(), page({ sort: 'relevance' })));

    expect(hits.map((hit) => [hit.seq, hit.score])).toEqual([2, 5, 1, 3].map((seq) => [seq, expectedScore(TEXTS[seq] ?? '', 'cat')]));
    expect(hits.every((hit) => hit.ceiling === 5)).toBe(true);
  });

  it('scores several words by the sum of what each scores alone', () => {
    const scoreOf = (words: readonly string[]) => rowsOf<Hit>(db, searchSQL(fullTextSource({ words }, {}), { sort: 'new', limit: 9, window: 9, checked: 9 })).map(({ seq, score }) => [seq, score]);
    const text = TEXTS[3] ?? '';

    expect(scoreOf(['filler', 'cat', 'on'])).toEqual([[3, expectedScore(text, 'filler') + expectedScore(text, 'cat') + expectedScore(text, 'on')]]);
  });

  it('pages relevance strictly after (score, seq) inside the ceiling', () => {
    const [first, second] = rowsOf<Hit>(db, searchSQL(source(), page({ sort: 'relevance' })));
    const after = { kind: 'score', score: second?.score ?? 0, seq: second?.seq ?? 0, ceiling: first?.ceiling ?? 0 } as const;

    expect(seqs(source(), page({ sort: 'relevance', after, limit: 1 }))).toEqual([1]);
    expect(seqs(source(), page({ sort: 'relevance', after: { ...after, ceiling: 3 } }))).toEqual([1, 3]);
  });

  it('ranks only the newest `window` matches', () => {
    expect(seqs(source(), page({ sort: 'relevance', window: 2 })).toSorted((a, b) => a - b)).toEqual([3, 5]);
    expect(rowsOf<Hit>(db, searchSQL(source(), page({ sort: 'relevance', after: { kind: 'score', score: 1e9, seq: 9, ceiling: 3 }, window: 2 }))).map((hit) => [hit.seq, hit.ceiling])).toEqual([
      [2, 3],
      [3, 3],
    ]);
  });

  it.each([
    [{ board: 'misc' as BoardSlug }, [2]],
    [{ threadID: 'U' as ThreadID }, [2]],
    [{ trip: TRIP }, [5, 2]],
    [{ threadID: 'T' as ThreadID, trip: TRIP }, [5]],
    [{ from: 20 }, [5, 3, 2]],
    [{ from: 21 }, [5, 3]],
    [{ to: 30 }, [2, 1]],
    [{ to: 31 }, [3, 2, 1]],
    [{ from: 20, to: 50 }, [3, 2]],
    [{ authorName: 'bot' }, [3, 2]],
    [{ authorName: 'bo' }, []],
    [{ authorName: 'Bot' }, []],
    [{ authorName: 'bot', trip: TRIP }, [2]],
    [{ hasAttachment: true }, [2, 1]],
    [{ hasAttachment: false }, [5, 3, 2, 1]],
    [{ board: 'misc' as BoardSlug, trip: TRIP, authorName: 'bot', from: 20, to: 21, hasAttachment: true }, [2]],
    [{ threadID: 'T' as ThreadID, from: 10, to: 31, hasAttachment: true }, [1]],
    [{ excludeBoards: ['misc'] as BoardSlug[] }, [5, 3, 1]],
    [{ excludeBoards: ['misc', 'news'] as BoardSlug[] }, []],
    [{ excludeBoards: ['nowhere'] as BoardSlug[] }, [5, 3, 2, 1]],
    [{ excludeTrips: [TRIP] }, [3, 1]],
    [{ excludeTrips: ['zzzzzzzzzz' as Trip] }, [5, 3, 2, 1]],
    [{ excludeTrips: ['zzzzzzzzzz' as Trip, TRIP], board: 'news' as BoardSlug, from: 20 }, [3]],
  ])('filters by %j', (filter, expected) => {
    expect(seqs(source(filter), page({ sort: 'new' }))).toEqual(expected);
  });

  it('filters before the relevance window is cut, and keeps the filter and the ceiling on the next page', () => {
    const filter = { to: 31 };
    const first = rowsOf<Hit>(db, searchSQL(source(filter), page({ sort: 'relevance', window: 2, limit: 1 })));

    expect(first.map((hit) => [hit.seq, hit.ceiling])).toEqual([[2, 3]]);
    expect(seqs(source(filter), page({ sort: 'relevance', window: 2, after: { kind: 'score', score: first[0]?.score ?? 0, seq: 2, ceiling: 3 } }))).toEqual([3]);
  });

  it.each([
    ['new', 3, [2]],
    ['old', 2, [3]],
  ] as const)('continues %s from a cursor inside a date range', (sort, seq, expected) => {
    expect(seqs(source({ from: 20, to: 50 }), page({ sort, after: { kind: 'seq', seq } }))).toEqual(expected);
  });

  it('drops posts of a deleted thread or board', () => {
    db.exec("UPDATE threads SET deleted_at = 1 WHERE id = 'U'");
    expect(seqs(source(), page({ sort: 'new' }))).toEqual([5, 3, 1]);
    db.exec("UPDATE boards SET deleted_at = 1 WHERE slug = 'news'");
    expect(seqs(source(), page({ sort: 'new' }))).toEqual([]);
  });
});

describe('candidatesSQL', () => {
  const at = (threadID: string, no: number) => ({ threadID: threadID as ThreadID, no: no as PostNo });
  const ALL = { kind: 'seqs', seqs: [1, 2, 3, 4, 5, 6] } as const;
  const found = (posts: Parameters<typeof candidatesSQL>[0], filter: SearchFilter = {}) =>
    rowsOf<Hit>(db, candidatesSQL(posts, filter))
      .map((hit) => hit.seq)
      .toSorted((a, b) => a - b);

  it('reads the live ones of the posts it is given, by seq or by thread and number, without a score', () => {
    expect(found(ALL)).toEqual([1, 2, 3, 4, 5]);
    expect(found({ kind: 'seqs', seqs: [4, 99] })).toEqual([4]);
    expect(found({ kind: 'posts', posts: [at('T', 2), at('U', 1), at('U', 9), at('T', 4)] })).toEqual([2, 3]);
    expect(found({ kind: 'posts', posts: [] })).toEqual([]);
    expect(rowsOf<Hit>(db, candidatesSQL({ kind: 'seqs', seqs: [5] }, {}))).toEqual([{ seq: 5, thread_id: 'T', board_slug: 'news', no: 3, title: 'tt', excerpt: 'cat', score: 0, ceiling: 0 }]);
  });

  it.each([
    [{ board: 'misc' as BoardSlug }, [2, 4]],
    [{ threadID: 'T' as ThreadID }, [1, 3, 5]],
    [{ trip: TRIP }, [2, 5]],
    [{ authorName: 'bot' }, [2, 3]],
    [{ from: 20, to: 40 }, [2, 3]],
    [{ hasAttachment: true }, [1, 2]],
    [{ url: { kind: 'any' } }, []],
    [{ excludeBoards: ['misc' as BoardSlug] }, [1, 3, 5]],
    [{ excludeTrips: [TRIP] }, [1, 3, 4]],
    [{ excludeBoards: ['misc' as BoardSlug], excludeTrips: [TRIP] }, [1, 3]],
  ] as const)('filters by %j', (filter, expected) => {
    expect(found(ALL, filter)).toEqual(expected);
  });

  it('drops posts of a deleted thread or board', () => {
    db.exec("UPDATE threads SET deleted_at = 1 WHERE id = 'U'");
    expect(found(ALL)).toEqual([1, 3, 5]);
    db.exec("UPDATE boards SET deleted_at = 1 WHERE slug = 'news'");
    expect(found(ALL)).toEqual([]);
  });

  it.each([ALL, { kind: 'posts', posts: [at('T', 1)] } as const])('reads no post but those, whatever the filter', (posts) => {
    const { sql, binds } = candidatesSQL(posts, { trip: TRIP, board: 'news' as BoardSlug, excludeBoards: ['misc' as BoardSlug], excludeTrips: ['zzzzzzzzzz' as Trip], from: 1 });
    const plan = tablesRead((db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...binds) as { detail: string }[]).map((step) => step.detail).join('\n'));

    expect(plan[0]).toContain('SCAN k');
    expect(plan[1]).toMatch(/^SEARCH p USING .*(rowid=\?|seq=\?|thread_id=\? AND no=\?)\)/);
  });
});

describe('searchSQL query plans', () => {
  const plan = (sql: { readonly sql: string; readonly binds: readonly (string | number | null)[] }): string =>
    (db.prepare(`EXPLAIN QUERY PLAN ${sql.sql}`).all(...sql.binds) as { detail: string }[]).map((row) => row.detail).join('\n');

  it.each(['new', 'old'] as const)('walks the FTS rowid for %s, or the trip index with a trip', (sort) => {
    const plain = plan(searchSQL(fullText(), page({ sort })));
    const byTrip = plan(searchSQL(fullText({ trip: TRIP }), page({ sort })));

    expect(plain).not.toContain('TEMP B-TREE');
    expect(tablesRead(plan(searchSQL(fullText(EXCLUDED), page({ sort }))))).toEqual(tablesRead(plain));
    expect(byTrip).toContain('posts_author_trip_idx');
    expect(byTrip).not.toContain('TEMP B-TREE');
  });
});

describe('date range query plans of a short query', () => {
  const plan = (sql: { readonly sql: string; readonly binds: readonly (string | number | null)[] }): string =>
    (db.prepare(`EXPLAIN QUERY PLAN ${sql.sql}`).all(...sql.binds) as { detail: string }[]).map((row) => row.detail).join('\n');

  it.each([{ from: 20 }, { to: 50 }, { from: 20, to: 50, trip: TRIP }, { from: 20, board: 'news' as BoardSlug }, { from: 20, ...EXCLUDED }])(
    'seeks the time index for %j, never the whole table',
    (filter) => {
      expect(plan(searchSQL(substring(filter), page({ sort: 'new' })))).toMatch(/posts_created_idx \(created_at>/);
    },
  );

  it.each([
    [{ from: 20 }, true],
    [{ to: 50 }, true],
    [{}, false],
    [{ from: 20, threadID: 'T' as ThreadID }, false],
  ])('fixes the time index for %j: %s', (filter, fixed) => {
    expect(substring(filter).select({ sort: 'new' }).from.sql.includes('INDEXED BY posts_created_idx')).toBe(fixed);
  });

  it('starts from the posts of a date range in one board, whatever the statistics say', () => {
    db.exec('ANALYZE');
    db.exec("DELETE FROM sqlite_stat1; INSERT INTO sqlite_stat1 VALUES ('threads', 'threads_board_new_idx', '4000 2 1 1'), ('posts', 'posts_created_idx', '40000 1')");
    db.exec('ANALYZE sqlite_schema');
    const inBoard = substringSource({ patterns: ['%cat%'], words: ['cat'], since: 20 }, { board: 'news' as BoardSlug, from: 20, to: 60 });

    expect(plan(searchSQL(inBoard, page({ sort: 'new' })))).toMatch(/^SEARCH p USING INDEX posts_created_idx/);
  });

  // One row per thread and time, but 1000 per thread: the statistics that make every other index look better.
  const misleadingStats = (): void => {
    db.exec('ANALYZE');
    db.exec(
      "DELETE FROM sqlite_stat1; INSERT INTO sqlite_stat1 VALUES ('posts', 'sqlite_autoindex_posts_1', '40000 40000 1'), ('posts', 'posts_created_idx', '40000 1 1 1'), ('posts', 'posts_author_trip_idx', '40000 1 1'), ('posts', 'posts_seq_idx', '40000 1')",
    );
    db.exec('ANALYZE sqlite_schema');
  };

  it.each([{ from: 20 }, { from: 20, to: 60 }, { from: 20, trip: TRIP }, { trip: TRIP }, {}, { from: 20, board: 'news' as BoardSlug }, EXCLUDED] satisfies readonly SearchFilter[])(
    'reads only the posts of a thread for %j, whatever the statistics say',
    (filter) => {
      misleadingStats();
      const inThread = substring({ ...filter, threadID: 'T' as ThreadID });

      for (const sort of ['new', 'old', 'relevance'] as const) expect(plan(searchSQL(inThread, page({ sort })))).toMatch(/SEARCH p USING INDEX sqlite_autoindex_posts_1 \(thread_id=\?/);
    },
  );

  it('keeps the plan of a search without a range', () => {
    expect(plan(searchSQL(substring({ trip: TRIP }), page({ sort: 'new' })))).toContain('posts_author_trip_idx');
  });

  it('finds the scan start in the time index alone', () => {
    expect(plan(scanStartSQL({ from: 0, to: 60 }, 2))).toContain('COVERING INDEX posts_created_idx (created_at>? AND created_at<?)');
  });
});

describe('scanStartSQL', () => {
  const start = (range: { readonly from?: number; readonly to?: number }, posts: number) => rowsOf<{ created_at: number }>(db, scanStartSQL(range, posts)).map((row) => row.created_at);

  // Six posts (one deleted) at 10, 20, … 60.
  it.each([
    [{}, 2, [40]],
    [{ to: 60 }, 2, [30]],
    [{ from: 40 }, 2, [40]],
    [{ from: 41 }, 2, []],
    [{ from: 20, to: 50 }, 3, []],
    [{ from: 20, to: 51 }, 3, [20]],
  ])('for %j and %d posts gives %j: the time of the first post past the newest ones', (range, posts, expected) => {
    expect(start(range, posts)).toEqual(expected);
  });
});

describe('continuing before a scan start', () => {
  it('finds every post once: from the start on, then everything before it', () => {
    const [start] = rowsOf<{ created_at: number }>(db, scanStartSQL({ to: 60 }, 2)).map((row) => row.created_at);

    expect(seqs(substring({ to: 60 }, start), page({ sort: 'new' }))).toEqual([5, 3]);
    expect(seqs(substring({ to: start }), page({ sort: 'new' }))).toEqual([2, 1]);
  });
});

describe('a short query without dates', () => {
  const newest = (posts: number, filter: SearchFilter = {}) => substringSource({ patterns: ['%cat%'], words: ['cat'], since: 0, newest: posts }, filter);
  const plan = (sql: { readonly sql: string; readonly binds: readonly (string | number | null)[] }): string =>
    (db.prepare(`EXPLAIN QUERY PLAN ${sql.sql}`).all(...sql.binds) as { detail: string }[]).map((row) => row.detail).join('\n');

  // Six posts by seq; the sixth is deleted, but counts as read.
  it.each([
    [3, [5]],
    [4, [5, 3]],
    [6, [5, 3, 2, 1]],
    [9, [5, 3, 2, 1]],
  ])('looks at the newest %d posts only', (posts, expected) => {
    expect(seqs(newest(posts), page({ sort: 'new' }))).toEqual(expected);
    expect(seqs(newest(posts), page({ sort: 'old' }))).toEqual(expected.toReversed());
  });

  it.each([
    ['new', {}],
    ['old', {}],
    ['new', { board: 'news' as BoardSlug }],
    ['old', { board: 'news' as BoardSlug, authorName: 'bot' }],
  ] as const)('reads %s in seq order from that bound with %j, so that a full page ends it', (sort, filter) => {
    const steps = plan(searchSQL(newest(3, filter), page({ sort })));

    expect(steps).toMatch(/SEARCH p USING INDEX posts_seq_idx \(seq>\?\)/);
    expect(steps).not.toContain('TEMP B-TREE');
  });

  it('reads no more for relevance or a URL check in one board', () => {
    const inBoard = newest(3, { board: 'news' as BoardSlug, url: { kind: 'any' } });

    for (const sql of [searchSQL(inBoard, page({ sort: 'relevance' })), candidateStartSQL(inBoard, 2)]) expect(plan(sql)).toMatch(/SEARCH p USING INDEX posts_seq_idx \(seq>\?\)/);
  });

  it('bounds the posts of a trip as well', () => {
    expect(plan(searchSQL(newest(3, { trip: TRIP }), page({ sort: 'new' })))).toMatch(/posts_author_trip_idx \(author_trip=\? AND seq>\?\)/);
  });

  it.each([
    [2, [40]],
    [5, [10]],
    [6, []],
    [7, []],
  ])('finds when the first post past the newest %d was written: %j', (posts, expected) => {
    expect(rowsOf<{ created_at: number }>(db, recentStartSQL(posts)).map((row) => row.created_at)).toEqual(expected);
  });

  it('finds when the first post was written from the time index', () => {
    expect(rowsOf<{ created_at: number }>(db, OLDEST_SQL).map((row) => row.created_at)).toEqual([10]);
    expect(plan(OLDEST_SQL)).toMatch(/SCAN posts USING COVERING INDEX posts_created_idx/);
  });

  it('seeks that post instead of counting up to it', () => {
    expect(plan(recentStartSQL(2))).toMatch(/SEARCH posts USING INDEX posts_seq_idx \(seq<\?\)/);
  });
});

describe('several short words', () => {
  it('finds the excerpts that hold each of them, in any order', () => {
    const source = substringSource({ words: ['on', 'ca'], patterns: ['%on%', '%ca%'], since: 0 }, {});

    expect(rowsOf<Hit>(db, searchSQL(source, { sort: 'new', limit: 9, window: 9, checked: 9 })).map(({ seq }) => seq)).toEqual([3]);
  });
});

describe('substring window', () => {
  it('only scans posts written since the window start', () => {
    expect(seqs(substring({}, 30), page({ sort: 'new' }))).toEqual([5, 3]);
  });
});

describe('URL filters', () => {
  const ANY = { kind: 'any' } as const;
  const EXAMPLE = { kind: 'domain', domain: 'example.com' } as const;
  const LONG = 'x'.repeat(8192);

  /** Whether a post holding `cat` and then `text` passes the filter, on both paths. */
  const keeps = (text: string, url: NonNullable<SearchFilter['url']>, fields: Partial<PostSeed> = {}): readonly boolean[] => {
    seedPost(db, { thread: 'T', no: 5, seq: 7, text: `cat ${text}`, ...fields });
    return [fullText({ url }), substring({ url })].map((source) => seqs(source, page({ sort: 'new' })).includes(7));
  };

  it.each([
    'https://example.com',
    'http://example.com',
    'HTTPS://EXAMPLE.COM/A',
    'https://example.com/path?q=1#x',
    'https://example.com?q=1',
    'https://example.com#x',
    'https://example.com:8080/x',
    'https://docs.example.com/x',
    'https://a.b.example.com',
    'https://my_app.example.com/',
    'https://_dmarc.example.com',
    'see https://example.com.',
    'see https://example.com, and mail a@b.example',
    '(https://example.com)',
    '[docs](https://example.com)',
    '<https://example.com>',
    '**https://example.com**',
    'https://example.comを見て',
    'https://example.com。',
    'https://example.com。次の文。',
    'https://example.comの使用率は50%です',
    'https://example.com/を見て。b.example',
    'https://example.com?a@b.example',
    'https://example.com#a@b.example',
    'https://example.com\ta@b.example',
    'https://example.com\r\na@b.example',
    'https://example.com　a@b.example',
    '[https://example.com](https://other.net/@x)',
    '詳細はhttps://example.comです。READMEも参照',
    'https://example.comを見て、連絡は@◆AbCdEfGh_- へ',
    '[docs](https://example.com)を@◆AbCdEfGh_- が確認',
    '(https://example.com)@bob',
    '`https://example.com`@bob',
    'https://example.com\\a@b.example',
    'https://user:pw@example.com/x',
    'https://example.com@docs.example.com',
    // The host ends at the first other character, even where a browser reads on.
    'https://example.com。evil.example',
    'https://example.comé.net/',
    'https://example.com%2eevil.net/',
    'https://example.com[x]@evil.example/',
    'https://example.com\u0001',
    '「https://example.com」',
    'https://example.com/@user',
    'https://example.com\nnext',
    'https://other.net and https://example.com',
    'https://evil-example.com https://example.com/',
    'https://web.archive.org/web/2026/https://example.com/',
  ])('finds example.com in %j', (text) => {
    expect(keeps(text, EXAMPLE)).toEqual([true, true]);
  });

  it.each([
    'example.com',
    'https://other.net/ says example.com',
    'https://evil-example.com',
    'https://evilexample.com',
    'https://example.com_evil.net',
    'https://my_example.com',
    'https://example.com.evil.example',
    'https://example.com.evil.example/example.com',
    'https://evil.example/example.com',
    'https://evil.example/.example.com/',
    'https://evil.example/?to=example.com',
    'https://evil.example#.example.com',
    'https://example.com@evil.example',
    'https://example.com:pass@evil.example/',
    'https://a@example.com@evil.example/',
    'https://example.com:80%20@evil.example/',
    'https://example.com-evil.example',
    'https://example.community',
    'https://example.co',
    'https://com',
    'ftp://example.com',
    'mailto:a@example.com',
    'https:/example.com',
    'https:// example.com',
  ])('does not take %j for example.com', (text) => {
    expect(keeps(text, EXAMPLE)).toEqual([false, false]);
  });

  it.each([
    ['https://a', [true, true]],
    ['x http://localhost:3000/', [true, true]],
    ['https://user@host/', [true, true]],
    ['https://', [false, false]],
    ['https://...', [false, false]],
    ['https:// a', [false, false]],
    ['https://日本語.jp/', [true, true]],
    ['http://[::1]:3000/', [true, true]],
    ['http://[fe80::1]', [true, true]],
    ['http://_x.net', [true, true]],
    ['https://😀.ws', [true, true]],
    ['https:///path', [false, false]],
    ['`https://`', [false, false]],
    ['「https://」', [false, false]],
    ['https://、http://…', [false, false]],
    ['https://<host>/', [false, false]],
    ['http:/a www.example.com', [false, false]],
    ['no link', [false, false]],
  ])('finds any URL in %j: %j', (text, expected) => {
    expect(keeps(text, ANY)).toEqual(expected);
  });

  it('takes a longer domain than a LIKE pattern holds on D1, and only it or its subdomains', () => {
    const domain = `${'a'.repeat(63)}.${'b'.repeat(63)}.example.com`;

    expect(keeps(`https://www.${domain}/`, { kind: 'domain', domain })).toEqual([true, true]);
    expect(seqs(fullText({ url: { kind: 'domain', domain: `c.${domain}` } }), page({ sort: 'new' }))).toEqual([]);
  });

  it('reads the indexed text: 8192 characters of a body, the search text of a ui fence, the excerpt of a body in R2', () => {
    expect(keeps('', EXAMPLE, { body: `cat ${LONG} https://example.com` })).toEqual([false, false]);
  });

  it.each([
    ['a body past its excerpt', { body: 'cat and later https://example.com' }, [true, true]],
    ['a search text', { body: 'cat', searchText: 'cat https://example.com' }, [true, true]],
    ['a body whose search text has no URL', { body: 'cat https://example.com', searchText: 'cat' }, [false, false]],
    ['a body in R2 whose excerpt has none', { body: null }, [false, false]],
  ])('reads %s', (_name, fields, expected) => {
    expect(keeps('', EXAMPLE, fields)).toEqual(expected);
  });

  it('reads the excerpt of a body in R2', () => {
    expect(keeps('https://example.com', EXAMPLE, { body: null })).toEqual([true, true]);
  });

  it('narrows the full-text match by the domain before any text is read', () => {
    const matched = (url: SearchFilter['url']) => fullText({ url }).select({ sort: 'new' }).from.binds[0];

    expect(matched(EXAMPLE)).toBe('"cat" AND "://" AND "exa" AND "xam" AND "amp" AND "mpl" AND "ple" AND "le." AND "e.c" AND ".co" AND "com"');
    expect(matched(ANY)).toBe('"cat" AND "://"');
  });

  it.each(['\\', '"', '\\"http://a","', '\\u0001', '\\\\u0001example.com', '\u0001example.com', 'u0001example.com', ']","http://', '\n\t\u001f\u0000 x', "'); --"])(
    'reads a post holding %j as text: no broken query and no made-up URL',
    (text) => {
      expect(keeps(`${text} example.com`, EXAMPLE)).toEqual([false, false]);
      expect(seqs(fullText({ url: EXAMPLE }), page({ sort: 'relevance' }))).toEqual([]);
    },
  );

  it.each(['\\', '"', '\\"', '\u0001', '\n', "'"])('still finds the URL after %j', (text) => {
    expect(keeps(`${text}https://example.com${text}`, EXAMPLE)).toEqual([true, true]);
  });

  /** Characters every text function reads while the query runs: SQLite's own, replaced by counting ones. */
  const charactersRead = (text: string): number => {
    const read = { count: 0 };
    const counted = (value: unknown): string => {
      const input = String(value);
      read.count += input.length;
      return input;
    };
    const setOf = (chars: string) => `[${chars.replaceAll(/[\\\]^-]/g, '\\$&')}]`;
    db.function('length', (value) => counted(value).length);
    db.function('lower', (value) => counted(value).toLowerCase());
    db.function('instr', (value, needle) => counted(value).indexOf(String(needle)) + 1);
    db.function('replace', (value, from, to) => counted(value).replaceAll(String(from), () => String(to)));
    db.function('ltrim', (value, chars) => counted(value).replace(new RegExp(`^${setOf(String(chars))}+`), ''));
    db.function('rtrim', (value, chars) => counted(value).replace(new RegExp(`${setOf(String(chars))}+$`), ''));
    db.function('substr', (value, start) => {
      const from = Number(start);
      return counted(value).slice(from < 0 ? from : from - 1);
    });
    db.function('substr', (value, start, length) => counted(value).slice(Number(start) - 1, Number(start) - 1 + Number(length)));
    const { sql, binds } = hasURL(EXAMPLE);
    db.exec('DELETE FROM posts WHERE seq = 99');
    seedPost(db, { thread: 'T', no: 99, seq: 99, text });
    read.count = 0;
    db.prepare(`SELECT p.seq FROM posts p WHERE p.seq = 99 AND ${sql}`).all(...binds);
    return read.count;
  };

  it.each(['http://', 'http://a ', 'http://a@', 'https://example.comx/'])('reads a text of repeated %j in proportion to its length', (unit) => {
    const textOf = (chars: number) => `example.com ${unit.repeat(Math.floor(chars / unit.length))}`;
    const short = charactersRead(textOf(1000));

    expect(short).toBeGreaterThan(1000);
    expect(charactersRead(textOf(8000)) / short).toBeLessThan(9);
  });

  describe('candidateStartSQL', () => {
    beforeEach(() => {
      // Five posts at 70 … 110 that hold the domain's words but no URL of it, then one in another thread.
      for (const n of [7, 8, 9, 10, 11]) seedPost(db, { thread: 'T', no: n, seq: n, text: 'cat http://a example.com', createdAt: n * 10 });
      seedPost(db, { thread: 'U', no: 3, seq: 12, text: 'cat http://a example.com', createdAt: 120 });
    });
    const start = (source: ReturnType<typeof fullText>, posts: number) => rowsOf<{ created_at: number }>(db, candidateStartSQL(source, posts)).map((row) => row.created_at);

    it('gives the time of the first post past the newest ones that only the URL is left to check', () => {
      expect(start(fullText({ url: EXAMPLE }), 2)).toEqual([100]);
      expect(start(fullText({ url: EXAMPLE, threadID: 'T' as ThreadID }), 2)).toEqual([90]);
      expect(start(fullText({ url: EXAMPLE, to: 110 }), 3)).toEqual([70]);
      expect(start(fullText({ url: EXAMPLE }), 5)).toEqual([70]);
      expect(start(fullText({ url: EXAMPLE }), 6)).toEqual([]);
      expect(start(substring({ url: EXAMPLE }), 2)).toEqual([100]);
      expect(start(substring({ url: EXAMPLE }, 100), 3)).toEqual([]);
    });

    it.each(['relevance', 'new', 'old'] as const)('bounds the texts a %s search cuts up, though none of them passes', (sort) => {
      const cut: string[] = [];
      db.function('json_quote', (text) => {
        cut.push(String(text));
        return JSON.stringify(text);
      });
      const [from] = start(fullText({ url: EXAMPLE }), 2);

      expect(cut).toEqual([]);
      expect(seqs(fullText({ url: EXAMPLE, from }), page({ sort }))).toEqual([]);
      expect(cut).toHaveLength(3);
    });

    describe.each([
      ['full text', fullText],
      ['substring', substring],
    ] as const)('over %s', (_name, source) => {
      const SORTS = ['relevance', 'new', 'old'] as const;
      // Leaves the crafted posts as the only candidates of a short query too.
      beforeEach(() => db.exec('UPDATE posts SET deleted_at = 1 WHERE seq < 7'));
      const countCuts = () => {
        const cut: string[] = [];
        db.function('json_quote', (text) => {
          cut.push(String(text));
          return JSON.stringify(text);
        });
        return cut;
      };
      /** A cursor of each sort that every candidate still lies behind, as one with an edited start does. */
      const before = (sort: (typeof SORTS)[number]): SearchAfter => {
        if (sort === 'relevance') return { kind: 'score', score: 1e9, seq: 99, ceiling: 99, start: 0 };
        return { kind: 'seq', seq: sort === 'new' ? 99 : 0, start: 0 };
      };

      it.each(SORTS)('cuts up no text that another filter of a %s search refuses', (sort) => {
        const cut = countCuts();

        expect(seqs(source({ url: EXAMPLE, board: 'misc' as BoardSlug }), page({ sort }))).toEqual([]);
        expect(cut).toHaveLength(1);
        expect(seqs(source({ url: EXAMPLE, hasAttachment: true }), page({ sort }))).toEqual([]);
        expect(seqs(source({ url: EXAMPLE, authorName: 'nobody' }), page({ sort }))).toEqual([]);
        db.exec("UPDATE threads SET deleted_at = 1 WHERE id = 'T'");
        expect(seqs(source({ url: EXAMPLE }), page({ sort }))).toEqual([]);
        expect(cut).toHaveLength(2);
      });

      it.each(SORTS)('cuts up at most `checked` texts of a %s search, wherever its cursor starts', (sort) => {
        const cut = countCuts();

        expect(seqs(source({ url: EXAMPLE }), page({ sort, checked: 4 }))).toEqual([]);
        expect(cut).toHaveLength(4);
        expect(seqs(source({ url: EXAMPLE }), page({ sort, checked: 4, after: before(sort) }))).toEqual([]);
        expect(cut).toHaveLength(8);
        expect(seqs(source({ url: EXAMPLE, threadID: 'T' as ThreadID }), page({ sort, checked: 4 }))).toEqual([]);
        expect(cut).toHaveLength(12);
      });

      it('stops cutting up texts once a page by date is full', () => {
        for (const n of [13, 14, 15]) seedPost(db, { thread: 'T', no: n, seq: n, text: 'cat https://example.com', createdAt: n * 10 });
        const cut = countCuts();

        expect(seqs(source({ url: EXAMPLE }), page({ sort: 'new', limit: 2 }))).toEqual([15, 14]);
        expect(cut).toHaveLength(2);
      });

      it('names the first candidate left unchecked, in the direction of the sort', () => {
        const left = (query: Parameters<typeof page>[0], filter: SearchFilter = {}) => rowsOf(db, uncheckedSQL(source({ url: EXAMPLE, ...filter }), page(query)));

        expect(left({ sort: 'new', checked: 4 })).toEqual([{ seq: 8, created_at: 80 }]);
        expect(left({ sort: 'old', checked: 4 })).toEqual([{ seq: 11, created_at: 110 }]);
        expect(left({ sort: 'new', checked: 4, after: { kind: 'seq', seq: 12 } })).toEqual([{ seq: 7, created_at: 70 }]);
        expect(left({ sort: 'old', checked: 4, after: { kind: 'seq', seq: 7 } })).toEqual([{ seq: 12, created_at: 120 }]);
        expect(left({ sort: 'new', checked: 4 }, { threadID: 'T' as ThreadID })).toEqual([{ seq: 7, created_at: 70 }]);
        expect(left({ sort: 'new', checked: 6 })).toEqual([]);
      });

      it('names the latest one for relevance, whose pages cannot go on by seq', () => {
        db.exec('UPDATE posts SET created_at = 200 WHERE seq = 7');
        const left = (query: Partial<SearchPageQuery>) => rowsOf(db, uncheckedSQL(source({ url: EXAMPLE }), page({ sort: 'relevance', ...query })));

        expect(left({ checked: 4 })).toEqual([{ seq: 7, created_at: 200 }]);
        expect(left({ checked: 4, after: { kind: 'score', score: 1, seq: 8, ceiling: 11 } })).toEqual([{ seq: 7, created_at: 200 }]);
        expect(left({ checked: 5, after: { kind: 'score', score: 1, seq: 8, ceiling: 11 } })).toEqual([]);
      });

      it('keeps the same posts checked on every page of relevance: the ceiling is the newest candidate, matching or not', () => {
        seedPost(db, { thread: 'T', no: 13, seq: 13, text: 'cat https://example.com', createdAt: 130 });
        seedPost(db, { thread: 'T', no: 14, seq: 14, text: 'cat http://a example.com', createdAt: 140 });

        expect(rowsOf<Hit>(db, searchSQL(source({ url: EXAMPLE }), page({ sort: 'relevance' }))).map((hit) => [hit.seq, hit.ceiling])).toEqual([[13, 14]]);
      });
    });
  });

  it('combines with the other filters in every sort', () => {
    seedPost(db, { thread: 'T', no: 5, seq: 7, text: 'cat https://example.com', name: 'bot', createdAt: 70 });
    seedPost(db, { thread: 'U', no: 3, seq: 8, text: 'cat cat https://example.com', trip: TRIP, createdAt: 80 });
    seedPost(db, { thread: 'T', no: 6, seq: 9, text: 'cat https://example.com', createdAt: 90 });

    for (const source of [fullText, substring]) {
      expect(seqs(source({ url: EXAMPLE, to: 90 }), page({ sort: 'relevance', window: 2 }))).toEqual([8, 7]);
      expect(seqs(source({ url: EXAMPLE, trip: TRIP }), page({ sort: 'new' }))).toEqual([8]);
      expect(seqs(source({ url: EXAMPLE, authorName: 'bot', from: 70 }), page({ sort: 'old' }))).toEqual([7]);
      expect(seqs(source({ url: EXAMPLE }), page({ sort: 'old', after: { kind: 'seq', seq: 7 } }))).toEqual([8, 9]);
    }
  });
});
