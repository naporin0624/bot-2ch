import type { Author, BoardSlug, PostNo, ThreadID, Trip } from '@bot-2ch/domain/model';
import type { DB } from './d1';
import { fromStorage } from './d1';
import { AMONG_NEWEST, excerptHolds, OLDEST_SQL, POSTS_FIRST, recentStartSQL } from './search-sql';
import { allOf, fragment } from './sql';
import type { Fragment } from './sql';
import { isRow, stoppedIn, WALK_SEQ, walkOf, withStop } from './walk-sql';
import type { StopRow } from './walk-sql';
import type { LatestFilter, LatestRepository, PostSummaryRow } from './ports';

export type PostSummaryDBRow = {
  readonly seq: number;
  readonly thread_id: string;
  readonly board_slug: string;
  readonly title: string;
  readonly no: number;
  readonly author_name: string;
  readonly author_trip: string | null;
  readonly excerpt: string;
  readonly created_at: number;
  readonly stopped_at?: null;
};

export const toPostSummary = (row: PostSummaryDBRow): PostSummaryRow => {
  const author: Author = { name: row.author_name, trip: row.author_trip as Trip | null };
  return {
    seq: row.seq,
    threadID: row.thread_id as ThreadID,
    board: row.board_slug as BoardSlug,
    title: row.title,
    no: row.no as PostNo,
    author,
    excerpt: row.excerpt,
    createdAt: row.created_at,
  };
};

const COLUMNS = 'p.seq, p.thread_id, t.board_slug, t.title, p.no, p.author_name, p.author_trip, p.excerpt, p.created_at';
const LIVE = 'p.deleted_at IS NULL AND t.deleted_at IS NULL AND b.deleted_at IS NULL';
const JOINS = 'JOIN threads t ON t.id = p.thread_id JOIN boards b ON b.slug = t.board_slug';

/** What each text match reads its rows from, and the seq in whose order. `stop` as in Walk. */
type TextPart = { readonly seq: string; readonly from: Fragment; readonly where: readonly (Fragment | undefined)[]; readonly stop: Fragment | undefined };

const below = (column: string, before: number | undefined): Fragment | undefined => (before === undefined ? undefined : fragment(`${column} < ?`, before));

const textPart = ({ text, trip }: LatestFilter, before: number | undefined, walked: number): TextPart => {
  switch (text?.kind) {
    case undefined:
      return { seq: 'p.seq', from: fragment(`FROM posts p ${JOINS}`), where: [below('p.seq', before)], stop: undefined };
    case 'fullText': {
      const { from, where, stop } = walkOf({ wanted: { words: text.words, inURL: [] }, filter: { trip }, direction: 'desc', reach: (column) => below(column, before), posts: walked });
      return { seq: WALK_SEQ, from, where, stop };
    }
    case 'substring':
      return {
        seq: 'p.seq',
        from: fragment(`FROM posts p ${POSTS_FIRST}`),
        where: [...excerptHolds(text.patterns), fragment('p.created_at >= ?', text.since), fragment(AMONG_NEWEST, text.newest), below('p.seq', before)],
        stop: undefined,
      };
    default: {
      const _exhaustive: never = text;
      return _exhaustive;
    }
  }
};

const ROW_COLUMNS = ['seq', 'thread_id', 'board_slug', 'title', 'no', 'author_name', 'author_trip', 'excerpt', 'created_at', 'stopped_at'] as const;

/**
 * Only the filters given become predicates (no `? IS NULL OR …`), so SQLite can seek an index for them:
 * a trip seeks posts_author_trip_idx (author_trip, seq), a board the threads of that board. A row with `stopped_at` is
 * no post of the page but where its walk stopped.
 */
export const latestSQL = (filter: LatestFilter, before: number | undefined, limit: number, walked: number): Fragment => {
  const { seq, from, where, stop } = textPart(filter, before, walked);
  const all = allOf([
    ...where,
    filter.board === undefined ? undefined : fragment('t.board_slug = ?', filter.board),
    filter.trip === undefined ? undefined : fragment('p.author_trip = ?', filter.trip),
    fragment(LIVE),
  ]);
  const page = { sql: `SELECT ${COLUMNS}, NULL AS stopped_at ${from.sql} WHERE ${all.sql} ORDER BY ${seq} DESC LIMIT ?`, binds: [...from.binds, ...all.binds, limit] };
  return withStop(page, stop, ROW_COLUMNS, limit);
};

export const createLatestRepository = (db: DB): LatestRepository => {
  const d1 = db.$client;
  const timeOf = ({ sql, binds }: Fragment) =>
    fromStorage(
      d1
        .prepare(sql)
        .bind(...binds)
        .first<{ readonly created_at: number }>(),
    ).map((row) => row?.created_at ?? null);
  return {
    latest: (filter: LatestFilter, before, limit, walked) => {
      const { sql, binds } = latestSQL(filter, before, limit, walked);
      return fromStorage(
        d1
          .prepare(sql)
          .bind(...binds)
          .all<PostSummaryDBRow | StopRow>(),
      ).map(({ results }) => ({ rows: results.filter(isRow).map(toPostSummary), stopped: stoppedIn(results) }));
    },
    recentStart: (posts) => timeOf(recentStartSQL(posts)),
    oldest: () => timeOf(OLDEST_SQL),
  };
};
