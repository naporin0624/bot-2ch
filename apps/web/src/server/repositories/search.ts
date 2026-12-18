import type { SearchAfter } from '@bot-2ch/domain/cursor';
import type { BoardSlug, EpochMillis, PostNo, ThreadID } from '@bot-2ch/domain/model';
import type { SearchSort } from '@bot-2ch/domain/read-params';
import type { DB } from './d1';
import { fromStorage } from './d1';
import type { ChangeRow, SearchFilter, SearchPageQuery, SearchRepository, SearchRow, UpdatesRepository } from './ports';
import { allOf, beyond, fragment, prepare } from './sql';
import type { Fragment } from './sql';

type HitRow = { readonly seq: number; readonly thread_id: string; readonly board_slug: string; readonly no: number; readonly title: string; readonly excerpt: string; readonly score: number };

const toHit = (row: HitRow): SearchRow => ({
  seq: row.seq,
  threadID: row.thread_id as ThreadID,
  board: row.board_slug as BoardSlug,
  no: row.no as PostNo,
  title: row.title,
  excerpt: row.excerpt,
  score: row.score,
});

/** Live post, thread and board (FTS drops deleted rows through triggers; LIKE has to check itself). */
const LIVE = 'p.deleted_at IS NULL AND t.deleted_at IS NULL AND b.deleted_at IS NULL';

/**
 * The relevance score of `text`: BM25's term-frequency part with fixed k1 = 1.2, b = 0.75 and an average length of
 * 1000 characters, scaled to an integer. It depends only on the post and the query, so it never moves while others
 * write (FTS5's bm25() reads corpus statistics and would make the relevance cursor skip or repeat hits).
 */
const scoreOf = (text: string, needle: string): Fragment => {
  const occurrences = `((length(lower(${text})) - length(replace(lower(${text}), lower(?), ''))) / length(?))`;
  return fragment(`CAST(1000000.0 * ${occurrences} * 2.2 / (${occurrences} + 1.2 * (0.25 + 0.75 * length(${text}) / 1000.0)) AS INTEGER)`, needle, needle, needle, needle);
};

const filterOf = (filter: SearchFilter, boardColumn: string): readonly (Fragment | undefined)[] => [
  filter.board === undefined ? undefined : fragment(`${boardColumn} = ?`, filter.board),
  filter.threadID === undefined ? undefined : fragment('p.thread_id = ?', filter.threadID),
  filter.trip === undefined ? undefined : fragment('p.author_trip = ?', filter.trip),
];

/** The keyset of each sort: seq for new / old (the FTS rowid), (score, seq) for relevance. */
const keysetOf = (after: SearchAfter | undefined, sort: SearchSort, seqColumn: string): Fragment | undefined => {
  if (after === undefined) return undefined;
  switch (after.kind) {
    case 'seq':
      return beyond(seqColumn, sort === 'old' ? 'asc' : 'desc', [after.seq]);
    case 'score':
      return beyond('score, seq', 'desc', [after.score, after.seq]);
    default: {
      const _exhaustive: never = after;
      return _exhaustive;
    }
  }
};

const orderOf = (sort: SearchSort, seqColumn: string): string => {
  switch (sort) {
    case 'relevance':
      return 'score DESC, seq DESC';
    case 'new':
      return `${seqColumn} DESC`;
    case 'old':
      return `${seqColumn} ASC`;
    default: {
      const _exhaustive: never = sort;
      return _exhaustive;
    }
  }
};

type Source = { readonly select: string; readonly score: Fragment; readonly where: readonly (Fragment | undefined)[]; readonly seqColumn: string };

/**
 * new / old put the keyset on the indexed seq column inside the scan; relevance wraps the scored rows and pages on
 * (score, seq) outside, since the score exists only once computed.
 */
export const searchSQL = (source: Source, page: SearchPageQuery): Fragment => {
  const columns = `p.seq AS seq, p.thread_id AS thread_id, t.board_slug AS board_slug, p.no AS no, t.title AS title, p.excerpt AS excerpt`;
  const inner = (extra: Fragment | undefined): Fragment => {
    const where = allOf([...source.where, extra]);
    return { sql: `SELECT ${columns}, ${source.score.sql} AS score ${source.select} WHERE ${where.sql}`, binds: [...source.score.binds, ...where.binds] };
  };
  if (page.sort === 'relevance') {
    const scored = inner(undefined);
    const keyset = keysetOf(page.after, page.sort, source.seqColumn);
    return {
      sql: `SELECT * FROM (${scored.sql})${keyset === undefined ? '' : ` WHERE ${keyset.sql}`} ORDER BY ${orderOf(page.sort, 'seq')} LIMIT ?`,
      binds: [...scored.binds, ...(keyset?.binds ?? []), page.limit],
    };
  }
  const scan = inner(keysetOf(page.after, page.sort, source.seqColumn));
  return { sql: `${scan.sql} ORDER BY ${orderOf(page.sort, source.seqColumn)} LIMIT ?`, binds: [...scan.binds, page.limit] };
};

const JOINS = 'JOIN threads t ON t.id = p.thread_id JOIN boards b ON b.slug = t.board_slug';

export const fullTextSource = (match: { readonly phrase: string; readonly needle: string }, filter: SearchFilter): Source => ({
  select: `FROM posts_fts f JOIN posts p ON p.seq = f.rowid ${JOINS}`,
  score: scoreOf('f.text', match.needle),
  where: [fragment('posts_fts MATCH ?', match.phrase), ...filterOf(filter, 'f.board_slug'), fragment(LIVE)],
  seqColumn: 'f.rowid',
});

export const substringSource = (match: { readonly pattern: string; readonly needle: string; readonly since: EpochMillis }, filter: SearchFilter): Source => ({
  select: `FROM posts p ${JOINS}`,
  score: scoreOf('p.excerpt', match.needle),
  where: [fragment("p.excerpt LIKE ? ESCAPE '\\'", match.pattern), ...filterOf(filter, 't.board_slug'), fragment('p.created_at >= ?', match.since), fragment(LIVE)],
  seqColumn: 'p.seq',
});

export const createSearchRepository = (db: DB): SearchRepository => {
  const d1 = db.$client;
  const run = (source: Source, page: SearchPageQuery) => {
    const { sql, binds } = searchSQL(source, page);
    return fromStorage(prepare(d1, sql, binds).all<HitRow>()).map(({ results }) => results.map(toHit));
  };
  return {
    fullText: (match, filter, page) => run(fullTextSource(match, filter), page),
    substring: (match, filter, page) => run(substringSource(match, filter), page),
  };
};

type ChangeRowRaw = { readonly seq: number; readonly thread_id: string; readonly board_slug: string; readonly title: string; readonly no: number };

export const createUpdatesRepository = (db: DB): UpdatesRepository => {
  const d1 = db.$client;
  return {
    // One batch is one snapshot: max(seq) and the rows agree, so nothing committed in between is skipped.
    changesSince: (since, board, limit) =>
      fromStorage(
        d1.batch([
          d1
            .prepare(
              `SELECT p.seq, p.thread_id, t.board_slug, t.title, p.no
               FROM posts p JOIN threads t ON t.id = p.thread_id JOIN boards b ON b.slug = t.board_slug
               WHERE p.seq > ?1 AND (?2 IS NULL OR t.board_slug = ?2) AND t.deleted_at IS NULL AND b.deleted_at IS NULL
               ORDER BY p.seq LIMIT ?3`,
            )
            .bind(since, board ?? null, limit),
          d1.prepare('SELECT COALESCE(MAX(seq), 0) AS max_seq FROM posts'),
        ]),
      ).map(([rows, max]) => ({
        rows: ((rows?.results ?? []) as readonly ChangeRowRaw[]).map(
          (row): ChangeRow => ({ seq: row.seq, threadID: row.thread_id as ThreadID, board: row.board_slug as BoardSlug, title: row.title, no: row.no as PostNo }),
        ),
        maxSeq: ((max?.results ?? [])[0] as { max_seq: number } | undefined)?.max_seq ?? 0,
      })),
  };
};
