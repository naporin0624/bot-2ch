import type { BoardSlug, PostNo, ThreadID, Trip } from '@bot-2ch/domain/model';
import type { StorageUnavailableError } from '@bot-2ch/domain/errors';
import { okAsync } from 'neverthrow';
import type { ResultAsync } from 'neverthrow';
import { correctedByIn, correctionsStatement } from './corrections';
import type { DB } from './d1';
import { fromStorage, prepare } from './d1';
import { hitTextsSQL } from './hit-texts-sql';
import type { ChangeRow, FoundRows, HitText, NeighbourRow, SearchPageQuery, SearchRepository, SearchRow, StoppedAt, UncheckedPost, UpdatesFrom, UpdatesRepository } from './ports';
import { toMentionRow } from './mentions';
import type { MentionDBRow } from './mentions';
import { neighboursSQL } from './neighbours-sql';
import { questionLinksIn, questionLinksStatement } from './questions';
import { candidatesSQL, candidateStartSQL, fullTextSource, OLDEST_SQL, recentStartSQL, scanStartSQL, searchSQL, substringSource, leavesUnchecked, uncheckedSQL } from './search-sql';
import type { RankedBounds, Source } from './search-sql';
import type { Fragment } from './sql';
import { isRow, latestTimeUpToSQL, stoppedIn, TIME_MARGIN } from './walk-sql';
import type { StopRow } from './walk-sql';

type HitRow = RankedBounds & {
  readonly seq: number;
  readonly thread_id: string;
  readonly board_slug: string;
  readonly no: number;
  readonly title: string;
  readonly excerpt: string;
  readonly score: number;
  readonly ceiling: number;
  readonly stopped_at?: null;
};

const toHit = (row: HitRow): Omit<SearchRow, 'correctedBy'> => ({
  seq: row.seq,
  threadID: row.thread_id as ThreadID,
  board: row.board_slug as BoardSlug,
  no: row.no as PostNo,
  title: row.title,
  excerpt: row.excerpt,
  score: row.score,
  ceiling: row.ceiling,
});

/** Read after the page is cut: inside the query, relevance would look them up for its whole window. */
const withLinks = (d1: D1Database, hits: readonly Omit<SearchRow, 'correctedBy'>[]): ResultAsync<readonly SearchRow[], StorageUnavailableError> =>
  hits.length === 0
    ? okAsync([])
    : fromStorage(d1.batch([correctionsStatement(d1, hits), questionLinksStatement(d1, hits)])).map(([corrections, questions]) => {
        const correctedBy = correctedByIn(corrections);
        const questionLinks = questionLinksIn(questions);
        return hits.map((hit) => ({ ...hit, correctedBy: correctedBy(hit), ...questionLinks(hit) }));
      });

type NeighbourDBRow = Pick<MentionDBRow, 'no' | 'author_name' | 'author_trip' | 'excerpt' | 'created_at'> & { readonly hit: number };

const toNeighbour = (row: NeighbourDBRow): NeighbourRow => ({
  hit: row.hit,
  post: { no: row.no as PostNo, author: { name: row.author_name, trip: row.author_trip as Trip | null }, excerpt: row.excerpt, createdAt: row.created_at },
});

type HitTextDBRow = Pick<MentionDBRow, 'author_name' | 'author_trip' | 'created_at'> & { readonly hit: number; readonly text: string };

const toHitText = (row: HitTextDBRow): HitText => ({
  hit: row.hit,
  author: { name: row.author_name, trip: row.author_trip as Trip | null },
  createdAt: row.created_at,
  text: row.text,
});

type UncheckedRow = { readonly seq: number; readonly created_at: number };
const uncheckedOf = ([row]: readonly UncheckedRow[]): UncheckedPost | null => (row === undefined ? null : { seq: row.seq, createdAt: row.created_at });

export const createSearchRepository = (db: DB): SearchRepository => {
  const d1 = db.$client;
  const statementOf = ({ sql, binds }: Fragment) => prepare(d1, sql, binds);
  const startOf = ({ sql, binds }: Fragment) => fromStorage(prepare(d1, sql, binds).first<{ readonly created_at: number | null }>()).map((row) => row?.created_at ?? null);
  /** A ranking whose window is full stops below the oldest post it ranked. A post keeps its time, so this may be read later. */
  const belowWindow = ([first]: readonly HitRow[], page: SearchPageQuery): ResultAsync<StoppedAt | null, StorageUnavailableError> => {
    const seq = (first?.lowest ?? 0) - 1;
    if (seq < 1 || page.after?.kind === 'score') return okAsync(null);
    return startOf(latestTimeUpToSQL(seq)).map((createdAt) => (createdAt === null ? null : { seq, createdAt }));
  };
  /** With a text check, one batch: a write between the two reads would move the post they part at. */
  const run = (source: Source, page: SearchPageQuery): ResultAsync<FoundRows, StorageUnavailableError> => {
    const statements = [searchSQL(source, page), ...(leavesUnchecked(source, page) ? [uncheckedSQL(source, page)] : [])].map(statementOf);
    return fromStorage(d1.batch<unknown>(statements)).andThen(([hits, unchecked]) => {
      const found = (hits?.results ?? []) as readonly (HitRow | StopRow)[];
      const rowsFound = found.filter(isRow);
      const stop = stoppedIn(found);
      const stopRead = stop === null ? belowWindow(rowsFound, page) : okAsync(stop);
      return withLinks(d1, rowsFound.slice(0, page.limit).map(toHit)).andThen((rows) =>
        stopRead.map((stopped) => ({ rows, unchecked: uncheckedOf((unchecked?.results ?? []) as readonly UncheckedRow[]), stopped })),
      );
    });
  };
  return {
    scanStart: (range, posts) => startOf(scanStartSQL(range, posts)),
    recentStart: (posts) => startOf(recentStartSQL(posts)),
    oldest: () => startOf(OLDEST_SQL),
    fullTextStart: (match, filter, posts, walked) => startOf(candidateStartSQL(fullTextSource(match, filter), posts, walked)),
    substringStart: (match, filter, posts) => startOf(candidateStartSQL(substringSource(match, filter), posts)),
    fullText: (match, filter, page) => run(fullTextSource(match, filter), page),
    substring: (match, filter, page) => run(substringSource(match, filter), page),
    candidates: (posts, filter) => fromStorage(statementOf(candidatesSQL(posts, filter)).all<HitRow>()).andThen(({ results }) => withLinks(d1, results.map(toHit))),
    neighbours: (hits, reach) => fromStorage(statementOf(neighboursSQL(hits, reach)).all<NeighbourDBRow>()).map(({ results }) => results.map(toNeighbour)),
    hitTexts: (hits) => fromStorage(statementOf(hitTextsSQL(hits)).all<HitTextDBRow>()).map(({ results }) => results.map(toHitText)),
  };
};

type ChangeRowRaw = {
  readonly seq: number;
  readonly thread_id: string;
  readonly board_slug: string;
  readonly title: string;
  readonly no: number;
  readonly author_trip: string | null;
  readonly live: number;
};

/** since_time: the lowest seq with a time at or after `at`, looking TIME_MARGIN posts below the first one by time (specs/updates-token.qnt). */
export const timeStartSQL = (at: string): string =>
  `SELECT seq FROM posts INDEXED BY posts_seq_idx
  WHERE seq >= (SELECT seq FROM posts INDEXED BY posts_created_idx WHERE created_at >= ${at} ORDER BY created_at, seq LIMIT 1) - ${TIME_MARGIN} AND created_at >= ${at} ORDER BY seq LIMIT 1`;

const MAX_SEQ_SQL = 'SELECT COALESCE(MAX(seq), 0) AS max_seq FROM posts';

/** Where a stream starts: after ?1; else before the since_time ?4 start (maxSeq when no post is that late); else ?5 posts before maxSeq. */
const START_SQL = `COALESCE(?1, (${timeStartSQL('?4')}) - 1, MAX(0, (${MAX_SEQ_SQL}) - COALESCE(?5, 0)))`;

/**
 * The posts after the start on board ?2 and outside the boards ?6 (a JSON array), at most ?3. The start is a scalar subquery so that it and the rows come from
 * one snapshot.
 */
export const UPDATES_SQL = `SELECT p.seq, p.thread_id, t.board_slug, t.title, p.no, p.author_trip, p.deleted_at IS NULL AS live
  FROM posts p JOIN threads t ON t.id = p.thread_id JOIN boards b ON b.slug = t.board_slug
  WHERE p.seq > ${START_SQL}
    AND (?2 IS NULL OR t.board_slug = ?2) AND (?6 IS NULL OR t.board_slug NOT IN (SELECT value FROM json_each(?6)))
    AND t.deleted_at IS NULL AND b.deleted_at IS NULL
  ORDER BY p.seq LIMIT ?3`;

/** The live calls of trip ?6 after the start and up to maxSeq, on board ?2, oldest first, at most ?3 (the joins of MENTIONS_SQL). */
export const CALLS_SQL = `SELECT m.seq, m.kind, m.thread_id, t.board_slug, t.title, m.no, p.author_name, p.author_trip, p.excerpt, p.created_at
  FROM post_mentions m JOIN posts p ON p.thread_id = m.thread_id AND p.no = m.no
    JOIN threads t ON t.id = m.thread_id JOIN boards b ON b.slug = t.board_slug
  WHERE m.trip = ?6 AND m.seq > ${START_SQL} AND m.seq <= (${MAX_SEQ_SQL})
    AND (?2 IS NULL OR t.board_slug = ?2) AND p.deleted_at IS NULL AND t.deleted_at IS NULL AND b.deleted_at IS NULL
  ORDER BY m.seq LIMIT ?3`;

/** The ?1 / ?4 / ?5 binds of START_SQL for the updates (`u`) or the calls (`c`). */
const startBinds = (from: UpdatesFrom, stream: 'u' | 'c'): readonly [number | null, number | null, number | null] => {
  switch (from.kind) {
    case 'at':
      return [from[stream], null, null];
    case 'time':
      return [null, from.at, null];
    case 'recent':
      return [null, null, from.posts];
    default: {
      const _exhaustive: never = from;
      return _exhaustive;
    }
  }
};

const toChangeRow = (row: ChangeRowRaw): ChangeRow => ({
  seq: row.seq,
  threadID: row.thread_id as ThreadID,
  board: row.board_slug as BoardSlug,
  title: row.title,
  no: row.no as PostNo,
  trip: row.author_trip as Trip | null,
  live: row.live === 1,
});

export const createUpdatesRepository = (db: DB): UpdatesRepository => {
  const d1 = db.$client;
  return {
    // One batch is one snapshot: max(seq), the rows and the calls agree, so nothing committed in between is skipped.
    whatsNew: ({ from, board, excludeBoards, trip, postsLimit, callsLimit }) => {
      const [u, at, recent] = startBinds(from, 'u');
      const [c] = startBinds(from, 'c');
      const statements = [
        d1.prepare(UPDATES_SQL).bind(u, board ?? null, postsLimit, at, recent, excludeBoards === undefined ? null : JSON.stringify(excludeBoards)),
        d1.prepare(MAX_SEQ_SQL),
        ...(trip === undefined ? [] : [d1.prepare(CALLS_SQL).bind(c, board ?? null, callsLimit, at, recent, trip)]),
      ];
      return fromStorage(d1.batch(statements)).map(([rows, max, calls]) => ({
        rows: ((rows?.results ?? []) as readonly ChangeRowRaw[]).map(toChangeRow),
        calls: ((calls?.results ?? []) as readonly MentionDBRow[]).map(toMentionRow),
        maxSeq: ((max?.results ?? [])[0] as { max_seq: number } | undefined)?.max_seq ?? 0,
      }));
    },
  };
};
