import type { SortOrder } from '@bot-2ch/domain/read-params';
import { checksOfNamed, checksOfOthers, INDEXED_TEXT, matchOf } from './full-text-sql';
import type { Wanted } from './full-text-sql';
import type { SearchFilter, StoppedAt } from './ports';
import { allOf, fragment, sqlDirection } from './sql';
import type { Fragment } from './sql';

// The candidates of a full-text search, in the order of seq, before any filter reads a post (specs/stopped-search.qnt).
// The LIMIT of the walk bounds what a call reads, however few of the candidates pass the rest.

export type WalkQuery = {
  readonly wanted: Wanted;
  readonly filter: Pick<SearchFilter, 'threadID' | 'trip' | 'from' | 'to'>;
  readonly direction: SortOrder;
  /** Where the page may read, on the column given. */
  readonly reach: (column: string) => Fragment | undefined;
  /** Candidates to look at; undefined: all of them. */
  readonly posts: number | undefined;
};

export type Walk = {
  /** FROM, with the candidate `w`, its post `p`, thread `t` and board `b`. */
  readonly from: Fragment;
  /** Whether the candidate holds what is wanted. */
  readonly where: readonly (Fragment | undefined)[];
  /** The first candidate past the bound, as `seq` and `stopped_at`; undefined when the walk has none. */
  readonly stop: Fragment | undefined;
};

/** The seq of a candidate, for the order of the rows. */
export const WALK_SEQ = 'w.seq';

/** The unique index: by the one of a trip, SQLite reads another entry for each post to see that it ends there. */
const JOINS = 'CROSS JOIN posts p INDEXED BY posts_seq_idx ON p.seq = w.seq CROSS JOIN threads t ON t.id = p.thread_id CROSS JOIN boards b ON b.slug = t.board_slug';

/** Posts that may stand between two whose times and seqs disagree on the order: a post takes its time first, and its seq once its body is saved. */
export const TIME_MARGIN = 100;

/** The part of the walk that can hold a time range, from the time index: `to_time` would else walk every newer candidate first. */
const timeReach = (column: string, { from, to }: WalkQuery['filter']): readonly (Fragment | undefined)[] => [
  from === undefined ? undefined : fragment(`${column} >= (SELECT seq FROM posts INDEXED BY posts_created_idx WHERE created_at >= ? ORDER BY created_at LIMIT 1) - ${TIME_MARGIN}`, from),
  to === undefined ? undefined : fragment(`${column} <= (SELECT seq FROM posts INDEXED BY posts_created_idx WHERE created_at < ? ORDER BY created_at DESC LIMIT 1) + ${TIME_MARGIN}`, to),
];

type Driver = { readonly table: string; readonly column: string; readonly where: Fragment; readonly isBounded: boolean; readonly checks: Walk['where'] };

/** What names the candidates: a thread (at most 1000 posts; `+` keeps SQLite off the index on seq), a trip by its index, else the words. */
const driverOf = ({ wanted, filter }: WalkQuery): Driver => {
  const checks = checksOfOthers(INDEXED_TEXT, wanted);
  if (filter.threadID !== undefined) return { table: 'posts', column: '+seq', where: fragment('thread_id = ?', filter.threadID), isBounded: true, checks };
  if (filter.trip !== undefined) return { table: 'posts INDEXED BY posts_author_trip_idx', column: 'seq', where: fragment('author_trip = ?', filter.trip), isBounded: false, checks };
  return { table: 'posts_fts', column: 'rowid', where: fragment('posts_fts MATCH ?', matchOf([...wanted.words, ...wanted.inURL])), isBounded: false, checks: checksOfNamed(INDEXED_TEXT, wanted) };
};

const candidatesOf = ({ table, column, where }: Driver, { filter, direction, reach }: WalkQuery): Fragment => {
  const walked = allOf([where, reach(column), ...timeReach(column, filter)]);
  return { sql: `SELECT ${column} AS seq FROM ${table} WHERE ${walked.sql} ORDER BY ${column} ${sqlDirection(direction)}`, binds: walked.binds };
};

/** The latest time among the posts from a seq down, or the earliest from it up: nothing left unread lies past it. */
const leftFrom = (direction: SortOrder, seq: string): string => {
  const [furthest, past] = direction === 'asc' ? ['MIN', '>='] : ['MAX', '<='];
  return `(SELECT ${furthest}(created_at) FROM (SELECT created_at FROM posts WHERE seq ${past} ${seq} ORDER BY seq ${sqlDirection(direction)} LIMIT ${TIME_MARGIN}))`;
};

/** No time (NULL) when there is no post from the seq down. */
export const latestTimeUpToSQL = (seq: number): Fragment => fragment(`SELECT ${leftFrom('desc', '?')} AS created_at`, seq);

export const walkOf = (query: WalkQuery): Walk => {
  const driver = driverOf(query);
  const { sql, binds } = candidatesOf(driver, query);
  const posts = driver.isBounded ? undefined : query.posts;
  return {
    // The LIMIT also keeps SQLite from merging the walk into the query around it, which would reorder the joins.
    from: { sql: `FROM (${sql} LIMIT ?) w ${JOINS}`, binds: [...binds, posts ?? -1] },
    where: driver.checks,
    stop: posts === undefined ? undefined : { sql: `SELECT s.seq AS seq, ${leftFrom(query.direction, 's.seq')} AS stopped_at FROM (${sql} LIMIT 1 OFFSET ?) s`, binds: [...binds, posts] },
  };
};

/**
 * The rows of a page, then the stop. Once the page is full the LIMIT ends the statement, and the stop, which walks
 * the candidates again, is never looked for. One statement, so nothing is written between the two.
 */
export const withStop = (page: Fragment, stop: Fragment | undefined, columns: readonly string[], limit: number): Fragment => {
  if (stop === undefined) return page;
  const row = columns.map((column) => (column === 'seq' || column === 'stopped_at' ? column : `NULL AS ${column}`)).join(', ');
  return { sql: `SELECT * FROM (${page.sql}) UNION ALL SELECT ${row} FROM (${stop.sql}) LIMIT ?`, binds: [...page.binds, ...stop.binds, limit] };
};

export type StopRow = { readonly seq: number; readonly stopped_at: number };
type Row = { readonly stopped_at?: null };

const isStop = (row: Row | StopRow): row is StopRow => typeof row.stopped_at === 'number';
/** A row of the page itself. */
export const isRow = <T extends Row>(row: T | StopRow): row is T => !isStop(row);

export const stoppedIn = (rows: readonly (Row | StopRow)[]): StoppedAt | null => {
  const stop = rows.find(isStop);
  return stop === undefined ? null : { seq: stop.seq, createdAt: stop.stopped_at };
};
