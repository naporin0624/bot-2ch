import type { SearchAfter } from '@bot-2ch/domain/cursor';
import type { EpochMillis } from '@bot-2ch/domain/model';
import type { SearchSort } from '@bot-2ch/domain/read-params';
import type { SearchFilter, SearchPageQuery } from './ports';
import { allOf, beyond, fragment } from './sql';
import type { Fragment } from './sql';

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

/** The relevance window stays where the first page put it: up to its newest seq. */
const ceilingOf = (after: SearchAfter | undefined, seqColumn: string): Fragment | undefined => (after?.kind === 'score' ? fragment(`${seqColumn} <= ?`, after.ceiling) : undefined);

export type Source = { readonly select: string; readonly text: string; readonly needle: string; readonly where: readonly (Fragment | undefined)[]; readonly seqColumn: string };

const COLUMNS = 'p.seq AS seq, p.thread_id AS thread_id, t.board_slug AS board_slug, p.no AS no, t.title AS title, p.excerpt AS excerpt';

/** new / old: the keyset on the indexed seq column inside the scan; only the returned rows are scored. */
const byDate = (source: Source, page: SearchPageQuery, direction: 'ASC' | 'DESC'): Fragment => {
  const score = scoreOf(source.text, source.needle);
  const where = allOf([...source.where, keysetOf(page.after, page.sort, source.seqColumn)]);
  return {
    sql: `SELECT ${COLUMNS}, ${score.sql} AS score, 0 AS ceiling ${source.select} WHERE ${where.sql} ORDER BY ${source.seqColumn} ${direction} LIMIT ?`,
    binds: [...score.binds, ...where.binds, page.limit],
  };
};

/**
 * relevance: score only the newest `window` matches (up to the cursor's ceiling), then page them on (score, seq)
 * outside, since the score exists only once computed. The window's newest seq rides along for the next cursor.
 */
const byRelevance = (source: Source, page: SearchPageQuery): Fragment => {
  const where = allOf([...source.where, ceilingOf(page.after, source.seqColumn)]);
  const score = scoreOf('body', source.needle);
  const keyset = keysetOf(page.after, page.sort, source.seqColumn);
  const newest = `SELECT ${COLUMNS}, ${source.text} AS body ${source.select} WHERE ${where.sql} ORDER BY ${source.seqColumn} DESC LIMIT ?`;
  const scored = `SELECT seq, thread_id, board_slug, no, title, excerpt, ${score.sql} AS score, MAX(seq) OVER () AS ceiling FROM (${newest})`;
  return {
    sql: `SELECT * FROM (${scored})${keyset === undefined ? '' : ` WHERE ${keyset.sql}`} ORDER BY score DESC, seq DESC LIMIT ?`,
    binds: [...score.binds, ...where.binds, page.window, ...(keyset?.binds ?? []), page.limit],
  };
};

export const searchSQL = (source: Source, page: SearchPageQuery): Fragment => {
  switch (page.sort) {
    case 'relevance':
      return byRelevance(source, page);
    case 'new':
      return byDate(source, page, 'DESC');
    case 'old':
      return byDate(source, page, 'ASC');
    default: {
      const _exhaustive: never = page.sort;
      return _exhaustive;
    }
  }
};

const JOINS = 'JOIN threads t ON t.id = p.thread_id JOIN boards b ON b.slug = t.board_slug';

/** The FTS rowid is the seq: walk it, or the trip index (author_trip, seq) when a trip narrows the posts first. */
const fullTextSeqColumn = (filter: SearchFilter): string => (filter.trip === undefined ? 'f.rowid' : 'p.seq');

export const fullTextSource = (match: { readonly phrase: string; readonly needle: string }, filter: SearchFilter): Source => ({
  select: `FROM posts_fts f JOIN posts p ON p.seq = f.rowid ${JOINS}`,
  text: 'f.text',
  needle: match.needle,
  where: [fragment('posts_fts MATCH ?', match.phrase), ...filterOf(filter, 'f.board_slug'), fragment(LIVE)],
  seqColumn: fullTextSeqColumn(filter),
});

export const substringSource = (match: { readonly pattern: string; readonly needle: string; readonly since: EpochMillis }, filter: SearchFilter): Source => ({
  select: `FROM posts p ${JOINS}`,
  text: 'p.excerpt',
  needle: match.needle,
  where: [fragment("p.excerpt LIKE ? ESCAPE '\\'", match.pattern), ...filterOf(filter, 't.board_slug'), fragment('p.created_at >= ?', match.since), fragment(LIVE)],
  seqColumn: 'p.seq',
});
