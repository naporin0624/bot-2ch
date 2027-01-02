import type { SearchAfter } from '@bot-2ch/domain/cursor';
import type { SearchSort, SortOrder } from '@bot-2ch/domain/read-params';
import { checkedWordsOf, INDEXED_TEXT } from './full-text-sql';
import type { CandidatePosts, FullTextMatch, SearchFilter, SearchPageQuery, SubstringMatch, TimeRange, URLFilter } from './ports';
import { allOf, beyond, fragment, sqlDirection } from './sql';
import type { Fragment } from './sql';
import { WALK_SEQ, walkOf, withStop } from './walk-sql';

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

/** The sum over the words, so a post dense in all of them comes before one that repeats a single word. */
const scoresOf = (text: string, words: readonly string[]): Fragment => {
  const scores = checkedWordsOf(words).map((word) => scoreOf(text, word));
  return { sql: scores.map(({ sql }) => sql).join(' + '), binds: scores.flatMap(({ binds }) => binds) };
};

/** Compared, so that SQLite tests it on the post: a bare EXISTS becomes a join, which runs after the threads are read. */
const HAS_ATTACHMENT = 'EXISTS (SELECT 1 FROM post_attachments pa WHERE pa.thread_id = p.thread_id AND pa.no = p.no) = 1';

const withinRange = (column: string, { from, to }: TimeRange): readonly (Fragment | undefined)[] => [
  from === undefined ? undefined : fragment(`${column} >= ?`, from),
  to === undefined ? undefined : fragment(`${column} < ?`, to),
];

/**
 * The indexed text as a JSON array split at each `http(s)://`: item 0 comes before the first URL, every later one
 * starts with a host. One pass over the text, where cutting the rest off per URL would read it once per URL. The text
 * keeps no backslash and no U+0001 of its own, so the `\u0001` json_quote writes is always one of these marks.
 */
const URL_ITEMS = (() => {
  const plain = `replace(replace(lower(${INDEXED_TEXT}), char(1), ' '), '\\', ' ')`;
  const marked = `replace(replace(${plain}, 'https://', 'http://'), 'http://', char(1))`;
  return `json_each('[' || replace(json_quote(${marked}), '\\u0001', '","') || ']')`;
})();

const HOST_CHARS = 'abcdefghijklmnopqrstuvwxyz0123456789-._';
/** What may stand before the @ of a host. Not the ( ) * ' , ; that prose and Markdown put after a URL. */
const USERINFO_CHARS = `${HOST_CHARS}~%:!$&+=`;

/** The part of `text` before the first character outside `chars`. */
const leading = (text: string, chars: string): string => `substr(${text}, 1, length(${text}) - length(ltrim(${text}, '${chars}')))`;
/**
 * The host of each URL that holds the domain somewhere: up to the last @ of the ASCII authority is userinfo. Each
 * LIMIT -1 keeps SQLite from merging the steps, which would run every trim of a step once per use of its result.
 */
const HOSTS = (() => {
  const urls = `SELECT value AS url, ${leading('value', `${USERINFO_CHARS}@`)} AS authority FROM ${URL_ITEMS} WHERE key > 0 AND instr(value, ?) > 0 LIMIT -1`;
  const hosts = `SELECT substr(url, length(rtrim(authority, '${USERINFO_CHARS}')) + 1) AS rest FROM (${urls}) LIMIT -1`;
  return `SELECT rtrim(${leading('rest', HOST_CHARS)}, '.') AS host FROM (${hosts}) LIMIT -1`;
})();

/** The start of any host: a letter or digit of any script, _ or an IPv6 [, but no space, dot, bracket or punctuation. */
const HOST_START = '[0-9a-z_[\u00c0-\u1fff\u3041-\ud7a3\u{10000}-\u{10ffff}]*';

/** Each instr() is a cheap look before the costly one: most texts, and most URLs of a text, do not hold the domain at all. */
export const hasURL = (url: URLFilter): Fragment => {
  switch (url.kind) {
    case 'any':
      return fragment(`instr(${INDEXED_TEXT}, '://') > 0 AND EXISTS (SELECT 1 FROM ${URL_ITEMS} WHERE key > 0 AND value GLOB '${HOST_START}')`);
    case 'domain':
      // Cut out with substr(): D1 takes LIKE and GLOB patterns of at most 50 bytes, and a domain may be longer.
      return fragment(
        `instr(lower(${INDEXED_TEXT}), ?) > 0 AND EXISTS (SELECT 1 FROM (${HOSTS}) WHERE substr('.' || host, -length(?) - 1) = '.' || ?)`,
        url.domain,
        url.domain,
        url.domain,
        url.domain,
      );
    default: {
      const _exhaustive: never = url;
      return _exhaustive;
    }
  }
};

const EXCLUDED = '(SELECT value FROM json_each(?))';

/** Every filter goes into the scan itself, so relevance cuts its window from posts that already passed. */
const filterOf = (filter: SearchFilter, boardColumn: string): readonly (Fragment | undefined)[] => [
  filter.board === undefined ? undefined : fragment(`${boardColumn} = ?`, filter.board),
  filter.excludeBoards === undefined ? undefined : fragment(`${boardColumn} NOT IN ${EXCLUDED}`, JSON.stringify(filter.excludeBoards)),
  filter.threadID === undefined ? undefined : fragment('p.thread_id = ?', filter.threadID),
  filter.trip === undefined ? undefined : fragment('p.author_trip = ?', filter.trip),
  filter.excludeTrips === undefined ? undefined : fragment(`(p.author_trip IS NULL OR p.author_trip NOT IN ${EXCLUDED})`, JSON.stringify(filter.excludeTrips)),
  filter.authorName === undefined ? undefined : fragment('p.author_name = ?', filter.authorName),
  ...withinRange('p.created_at', filter),
  filter.hasAttachment === true ? fragment(HAS_ATTACHMENT) : undefined,
];

/** The filter that reads whole texts; `Source.select` holds the cheap ones, which decide who its candidates are. */
const textCheckOf = ({ url }: SearchFilter): Fragment | undefined => (url === undefined ? undefined : hasURL(url));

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

/** The relevance window stays where the first page put it: up to its newest seq, and down to the post it stopped at. */
const windowOf = (after: SearchAfter | undefined, seqColumn: string): Fragment | undefined => {
  if (after?.kind !== 'score') return undefined;
  const ceiling = fragment(`${seqColumn} <= ?`, after.ceiling);
  return after.stopped === undefined ? ceiling : allOf([ceiling, fragment(`${seqColumn} > ?`, after.stopped.seq)]);
};

type Place = Pick<SearchPageQuery, 'sort' | 'after' | 'walked'>;

/** What a page reads its rows from; `stop` as in Walk. */
type Selection = { readonly from: Fragment; readonly where: readonly (Fragment | undefined)[]; readonly stop: Fragment | undefined };

export type Source = {
  readonly select: (place: Place) => Selection;
  readonly text: string;
  readonly words: readonly string[];
  readonly textCheck: Fragment | undefined;
  readonly seqColumn: string;
};

const directionOf = (sort: SearchSort): SortOrder => (sort === 'old' ? 'asc' : 'desc');
const seqOrderOf = (sort: SearchSort): 'ASC' | 'DESC' => sqlDirection(directionOf(sort));

/** Where a page may read, on the seq column: past the cursor for new / old, inside its window for relevance. */
const reachOf = ({ after, sort }: Place, seqColumn: string): Fragment | undefined => (sort === 'relevance' ? windowOf(after, seqColumn) : keysetOf(after, sort, seqColumn));

/**
 * The posts a text check may read, in the order of the page: they passed every other filter. The column selected is
 * the one ordered by, so that SQLite knows the rows are in order and new / old stop at a full page.
 */
const candidatesOf = (source: Source, page: Place): Fragment => {
  const selection = source.select(page);
  const where = allOf(selection.where);
  return {
    sql: `SELECT ${source.seqColumn} AS seq, p.created_at AS created_at ${selection.from.sql} WHERE ${where.sql} ORDER BY ${source.seqColumn} ${seqOrderOf(page.sort)}`,
    binds: [...selection.from.binds, ...where.binds],
  };
};

type Scan = { readonly from: Fragment; readonly where: Fragment; readonly seqColumn: string };

/**
 * What a page reads its hits from. The LIMIT keeps SQLite from merging the candidates into the query around them, and
 * CROSS JOIN keeps them first: otherwise a text is checked before its board, thread or attachments are.
 */
const scanOf = (source: Source, page: SearchPageQuery): Scan => {
  if (source.textCheck === undefined) {
    const { from, where } = source.select(page);
    return { from, where: allOf(where), seqColumn: source.seqColumn };
  }
  const candidates = candidatesOf(source, page);
  const checked = `${candidates.sql} LIMIT ?`;
  // Only relevance needs the newest seq: MAX() OVER () loses the order that lets new / old stop at a full page.
  const picked = page.sort === 'relevance' ? `SELECT seq, MAX(seq) OVER () AS newest FROM (${checked})` : checked;
  return {
    from: {
      sql: `FROM (${picked}) c CROSS JOIN posts p ON p.seq = c.seq CROSS JOIN threads t ON t.id = p.thread_id`,
      binds: [...candidates.binds, page.checked],
    },
    where: source.textCheck,
    seqColumn: 'c.seq',
  };
};

const COLUMNS = 'p.seq AS seq, p.thread_id AS thread_id, t.board_slug AS board_slug, p.no AS no, t.title AS title, p.excerpt AS excerpt';
const FOUND_COLUMNS = ['seq', 'thread_id', 'board_slug', 'no', 'title', 'excerpt'] as const;
/** What relevance reads besides: `lowest`, the oldest post it ranked, when its window was full. */
export type RankedBounds = { readonly lowest?: number | null };
const HIT_COLUMNS = [...FOUND_COLUMNS, 'score', 'ceiling', 'stopped_at'] as const;
const MATCH_COLUMNS = [...FOUND_COLUMNS, 'body', 'newest', 'stopped_at'] as const;

/** new / old: the keyset on the indexed seq column inside the scan; only the returned rows are scored. A row with `stopped_at` is no hit but where the walk stopped. */
const byDate = (source: Source, page: SearchPageQuery): Fragment => {
  const score = scoresOf(source.text, source.words);
  const { from, where, seqColumn } = scanOf(source, page);
  const hits = {
    sql: `SELECT ${COLUMNS}, ${score.sql} AS score, 0 AS ceiling, NULL AS stopped_at ${from.sql} WHERE ${where.sql} ORDER BY ${seqColumn} ${seqOrderOf(page.sort)} LIMIT ?`,
    binds: [...score.binds, ...from.binds, ...where.binds, page.limit],
  };
  return withStop(hits, source.select(page).stop, HIT_COLUMNS, page.limit);
};

/**
 * relevance: score only the newest `window` matches (up to the cursor's ceiling), then page them on (score, seq)
 * outside, since the score exists only once computed. The newest seq read rides along for the next cursor. Where the walk
 * stopped comes first on every page, on top of `limit`; a full window never looks for it.
 */
const byRelevance = (source: Source, page: SearchPageQuery): Fragment => {
  const { from, where, seqColumn } = scanOf(source, page);
  const score = scoresOf('body', source.words);
  const keyset = keysetOf(page.after, page.sort, source.seqColumn);
  const newest = source.textCheck === undefined ? 'p.seq' : 'c.newest';
  const matches = `SELECT ${COLUMNS}, ${source.text} AS body, ${newest} AS newest, NULL AS stopped_at ${from.sql} WHERE ${where.sql} ORDER BY ${seqColumn} DESC LIMIT ?`;
  const { stop } = source.select(page);
  const read = withStop({ sql: matches, binds: [...from.binds, ...where.binds, page.window] }, stop, MATCH_COLUMNS, page.window);
  // A stop has no `no`, so COUNT(no) leaves it out.
  const lowest = 'CASE WHEN COUNT(no) OVER () = ? THEN MIN(seq) OVER () END AS lowest';
  const scored = `SELECT seq, thread_id, board_slug, no, title, excerpt, ${score.sql} AS score, MAX(newest) OVER () AS ceiling, stopped_at, ${lowest} FROM (${read.sql})`;
  return {
    sql: `SELECT * FROM (${scored})${keyset === undefined ? '' : ` WHERE stopped_at IS NOT NULL OR ${keyset.sql}`} ORDER BY stopped_at IS NULL, score DESC, seq DESC LIMIT ?`,
    binds: [...score.binds, page.window, ...read.binds, ...(keyset?.binds ?? []), stop === undefined ? page.limit : page.limit + 1],
  };
};

/** Whether a page may leave a text unchecked: a walk that stops within `checked` posts has none past them. */
export const leavesUnchecked = (source: Source, page: SearchPageQuery): boolean => source.textCheck !== undefined && (source.select(page).stop === undefined || (page.walked ?? 0) > page.checked);

export const searchSQL = (source: Source, page: SearchPageQuery): Fragment => (page.sort === 'relevance' ? byRelevance(source, page) : byDate(source, page));

/**
 * The post a page with a text check could not get to: the first past its `checked` candidates, or for relevance,
 * whose pages do not go on by seq, the latest written of them all. No row when the page reads every candidate.
 */
export const uncheckedSQL = (source: Source, page: SearchPageQuery): Fragment => {
  const { sql, binds } = candidatesOf(source, page);
  if (page.sort !== 'relevance') return { sql: `${sql} LIMIT 1 OFFSET ?`, binds: [...binds, page.checked] };
  return { sql: `SELECT seq, created_at FROM (${sql} LIMIT -1 OFFSET ?) ORDER BY created_at DESC LIMIT 1`, binds: [...binds, page.checked] };
};

/** What every URL of the filter contains, so that few texts are read for one. */
const textsOfURL = (url: URLFilter | undefined): readonly string[] => {
  if (url === undefined) return [];
  return ['://', ...(url.kind === 'domain' ? [url.domain] : [])];
};

export const fullTextSource = (match: FullTextMatch, filter: SearchFilter): Source => ({
  select: (place) => {
    const reach = (column: string) => reachOf(place, column);
    const { from, where, stop } = walkOf({ wanted: { words: match.words, inURL: textsOfURL(filter.url) }, filter, direction: directionOf(place.sort), reach, posts: place.walked });
    return { from, where: [...filterOf(filter, 't.board_slug'), fragment(LIVE), ...where], stop };
  },
  text: INDEXED_TEXT,
  words: match.words,
  textCheck: textCheckOf(filter),
  seqColumn: WALK_SEQ,
});

/** The newest `?` posts of the board. seq counts up by one per post, so they are found without reading any. */
export const AMONG_NEWEST = 'p.seq > (SELECT MAX(seq) FROM posts) - ?';
/** Joins that keep the posts first. With a board, SQLite would else start from its threads and read every post of them. */
export const POSTS_FIRST = 'CROSS JOIN threads t ON t.id = p.thread_id CROSS JOIN boards b ON b.slug = t.board_slug';

/**
 * The posts of a short query, by an index that bounds the rows read: a thread (at most 1000 posts) by the primary key,
 * a date range by the time index. Left to its statistics, SQLite may walk every post in the order of the page.
 */
const scannedPosts = ({ threadID, from, to }: SearchFilter): string => {
  if (threadID !== undefined) return 'posts p INDEXED BY sqlite_autoindex_posts_1';
  return from !== undefined || to !== undefined ? 'posts p INDEXED BY posts_created_idx' : 'posts p';
};

/** For words too short for the index. */
export const excerptHolds = (patterns: readonly string[]): readonly Fragment[] => checkedWordsOf(patterns).map((pattern) => fragment("p.excerpt LIKE ? ESCAPE '\\'", pattern));

export const substringSource = (match: SubstringMatch, filter: SearchFilter): Source => ({
  select: (place) => ({
    from: fragment(`FROM ${scannedPosts(filter)} ${POSTS_FIRST}`),
    where: [
      ...excerptHolds(match.patterns),
      match.newest === undefined ? undefined : fragment(AMONG_NEWEST, match.newest),
      // One lower bound: with two, SQLite may seek the index with the earlier one.
      ...filterOf({ ...filter, from: Math.max(match.since, filter.from ?? match.since) }, 't.board_slug'),
      fragment(LIVE),
      reachOf(place, 'p.seq'),
    ],
    stop: undefined,
  }),
  text: 'p.excerpt',
  words: match.words,
  textCheck: textCheckOf(filter),
  seqColumn: 'p.seq',
});

const candidateKeys = (posts: CandidatePosts): { readonly on: string; readonly keys: unknown } => {
  switch (posts.kind) {
    case 'posts':
      return { on: 'p.thread_id = k.value ->> 0 AND p.no = k.value ->> 1', keys: posts.posts.map(({ threadID, no }) => [threadID, no]) };
    case 'seqs':
      return { on: 'p.seq = k.value', keys: posts.seqs };
    default: {
      const _exhaustive: never = posts;
      return _exhaustive;
    }
  }
};

/** Semantic candidates against D1, every filter again. CROSS JOIN starts from them, so no filter reads any other post. */
export const candidatesSQL = (posts: CandidatePosts, filter: SearchFilter): Fragment => {
  const { on, keys } = candidateKeys(posts);
  const where = allOf([...filterOf(filter, 't.board_slug'), fragment(LIVE), textCheckOf(filter)]);
  return {
    sql: `SELECT ${COLUMNS}, 0 AS score, 0 AS ceiling FROM json_each(?) k CROSS JOIN posts p ON ${on} CROSS JOIN threads t ON t.id = p.thread_id CROSS JOIN boards b ON b.slug = t.board_slug WHERE ${where.sql}`,
    binds: [JSON.stringify(keys), ...where.binds],
  };
};

/**
 * The time of the first candidate of a text check past the newest `posts`; no row when there are no more. Read before
 * the search: a post that fails the check fills no page, so a LIMIT alone would let the search read every candidate.
 */
export const candidateStartSQL = (source: Source, posts: number, walked?: number): Fragment => {
  const { sql, binds } = candidatesOf(source, { sort: 'new', walked });
  return { sql: `${sql} LIMIT 1 OFFSET ?`, binds: [...binds, posts] };
};

/** The time of the first post past the newest `posts` of the range, from the time index alone; no row when the range holds no more. */
export const scanStartSQL = (range: TimeRange, posts: number): Fragment => {
  const where = allOf(withinRange('created_at', { ...range, from: range.from ?? 0 }));
  return { sql: `SELECT created_at FROM posts INDEXED BY posts_created_idx WHERE ${where.sql} ORDER BY created_at DESC LIMIT 1 OFFSET ?`, binds: [...where.binds, posts] };
};

/** The time of the first post past the newest `posts` by seq; no row when there are no more. */
export const recentStartSQL = (posts: number): Fragment => fragment('SELECT created_at FROM posts WHERE seq <= (SELECT MAX(seq) FROM posts) - ? ORDER BY seq DESC LIMIT 1', posts);

export const OLDEST_SQL: Fragment = fragment('SELECT created_at FROM posts ORDER BY created_at LIMIT 1');
