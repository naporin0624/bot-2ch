// Prints how deep replies go, how long posts are and how threads branch, per thread and per week. Numbers only.
// Read-only. Run: pnpm -s -w drift:measure, with the deploy env file loaded. docs/development.md lists the options.
import { spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { maskValues } from './lib/d1-usage';
import { seededSample } from './lib/seeded-sample';
import { type PostRow, countOf, driftLines, measureThreads, postsOf, sampleLinesOf, threadsOf, timeOf } from './lib/thread-drift';

const PAGE = 4000;
const MAX_ANSWER_BYTES = 256 * 1024 * 1024;

const fail = (message: string): never => {
  console.error(`thread drift: ${message}`);
  process.exit(1);
};

const required = (name: string): string => {
  const value = process.env[name] ?? '';
  return value === '' ? fail(`${name} is not set. Load the deploy env file first.`) : value;
};

const { values } = parseArgs({
  options: {
    thread: { type: 'string', multiple: true, default: [] },
    board: { type: 'string', multiple: true, default: [] },
    'exclude-board': { type: 'string', multiple: true, default: [] },
    since: { type: 'string', default: '1970-01-01T00:00:00Z' },
    until: { type: 'string' },
    split: { type: 'string' },
    'min-posts': { type: 'string', default: '20' },
    sample: { type: 'string' },
    'sample-to': { type: 'string' },
    seed: { type: 'string', default: '1' },
  },
});

const timeArgument = (name: string, text: string): number => timeOf(text) ?? fail(`--${name} takes a time with its zone, such as 2026-03-01T05:30:00Z.`);
const countArgument = (name: string, text: string): number => (/^[1-9]\d{0,5}$/.test(text) ? Number(text) : fail(`--${name} takes a whole number from 1.`));

const now = Date.now();
const until = Math.min(now, values.until === undefined ? now : timeArgument('until', values.until));
const since = timeArgument('since', values.since);
const split = values.split === undefined ? undefined : timeArgument('split', values.split);
const minPosts = countArgument('min-posts', values['min-posts']);
if (since >= until) fail('--since must be before --until.');
if (split !== undefined && (split <= since || split >= until)) fail('--split must be between --since and --until.');

/** The sample holds text of the board, so it never lands in this repository or one of its worktrees. */
const samplePath = (): string => {
  const path = resolve(values['sample-to'] ?? fail('--sample needs --sample-to <file outside the repository>.'));
  const common = spawnSync('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], { cwd: import.meta.dirname, encoding: 'utf8' }).stdout.trim();
  const isOutside = [join(common, '..'), join(import.meta.dirname, '..')].map((root) => relative(root, path)).every((from) => from.startsWith('..') || isAbsolute(from));
  return isOutside ? path : fail('--sample-to must be outside the repository.');
};
const sample = values.sample === undefined ? undefined : { count: countArgument('sample', values.sample), path: samplePath() };

const profile = required('BOT2CH_CF_PROFILE');
const databaseID = required('BOT2CH_D1_ID');

const parseJSON = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
};

/** `label` stands for the call in errors. Every `sql` is one of the SELECT statements below. */
const query = <T>(label: string, sql: string, params: readonly unknown[], read: (response: unknown) => T | undefined): T => {
  const { status, stdout, stderr } = spawnSync('pnpm', ['-s', 'exec', 'cf', 'd1', 'query', databaseID, '--profile', profile, '--body', JSON.stringify({ sql, params: params.map(String) })], {
    cwd: join(import.meta.dirname, '../apps/web'),
    encoding: 'utf8',
    maxBuffer: MAX_ANSWER_BYTES,
  });
  if (status !== 0) return fail(`reading ${label} failed.\n${maskValues(stderr ?? '', process.env)}`);
  return read(parseJSON(stdout)) ?? fail(`D1 answered ${label} in a form this script cannot read.`);
};

// A post 1 that names an older thread is taken as started from it; there is no stored link.
const THREADS = `
  SELECT t.id, t.created_at, coalesce(t.rules, '[]') AS rules,
    EXISTS (
      SELECT 1 FROM posts AS opening JOIN threads AS older ON older.created_at < t.created_at
      WHERE opening.thread_id = t.id AND opening.no = 1 AND opening.deleted_at IS NULL
        AND instr(coalesce(opening.body_inline, opening.search_text, opening.excerpt), older.id) > 0
    ) AS from_another
  FROM threads AS t JOIN boards AS b ON b.slug = t.board_slug
  WHERE t.deleted_at IS NULL AND b.deleted_at IS NULL AND t.created_at < CAST(?1 AS INTEGER)
    AND (json_array_length(?2) = 0 OR t.id IN (SELECT value FROM json_each(?2)))
    AND (json_array_length(?3) = 0 OR t.board_slug IN (SELECT value FROM json_each(?3)))
    AND t.board_slug NOT IN (SELECT value FROM json_each(?4))`;

const LIVE_POSTS = `FROM posts WHERE deleted_at IS NULL AND created_at < CAST(?1 AS INTEGER) AND thread_id IN (SELECT value FROM json_each(?2))`;

const POST_COUNT = `SELECT count(*) AS n ${LIVE_POSTS}`;

// Trips and names stay in D1: an author leaves it as a rank.
const POSTS = `
  WITH live AS (SELECT thread_id, no, seq, created_at, body_chars AS chars, dense_rank() OVER (ORDER BY coalesce('◆' || author_trip, author_name)) AS author ${LIVE_POSTS})
  SELECT *, (SELECT group_concat(r.to_no) FROM post_replies AS r WHERE r.thread_id = live.thread_id AND r.from_no = live.no) AS reply_to
  FROM live WHERE seq > CAST(?3 AS INTEGER) ORDER BY seq LIMIT ${PAGE}`;

const SAMPLED = `
  SELECT p.thread_id, p.no, t.title, p.created_at, coalesce(p.body_inline, p.search_text, p.excerpt) AS body,
    (SELECT coalesce(o.body_inline, o.search_text, o.excerpt) FROM posts AS o WHERE o.thread_id = p.thread_id AND o.no = 1 AND o.deleted_at IS NULL) AS opening,
    (SELECT json_group_array(json_object('no', a.no, 'body', coalesce(a.body_inline, a.search_text, a.excerpt)))
      FROM post_replies AS r JOIN posts AS a ON a.thread_id = r.thread_id AND a.no = r.to_no
      WHERE r.thread_id = p.thread_id AND r.from_no = p.no AND a.deleted_at IS NULL) AS answered
  FROM json_each(?1) AS picked JOIN threads AS t ON t.id = json_extract(picked.value, '$[0]')
    JOIN posts AS p ON p.thread_id = t.id AND p.no = json_extract(picked.value, '$[1]')
  WHERE p.deleted_at IS NULL`;

const threads = query('the threads', THREADS, [until, JSON.stringify(values.thread), JSON.stringify(values.board), JSON.stringify(values['exclude-board'])], threadsOf);
if (threads.length === 0) fail('no thread matches.');
const threadIDs = JSON.stringify(threads.map(({ id }) => id));

const postsAfter = (seq: number): readonly PostRow[] => {
  const page = query('the posts', POSTS, [until, threadIDs, seq], postsOf);
  const last = page.at(-1);
  return last === undefined || page.length < PAGE ? page : [...page, ...postsAfter(last.seq)];
};

const posts = postsAfter(0);
const expected = query('the number of posts', POST_COUNT, [until, threadIDs], countOf);
if (posts.length !== expected) fail(`read ${posts.length} posts of ${expected}. Run it again.`);

const first = threads.reduce((earliest, { createdAt }) => Math.min(earliest, createdAt), until);
const window = { since: Math.max(since, first), until };
if (window.since >= window.until) fail('no thread started before --until.');

const writeSample = ({ count, path }: { readonly count: number; readonly path: string }): void => {
  const candidates = measureThreads(threads, posts, split).flatMap(({ id, measured }) => measured.filter(({ createdAt }) => createdAt >= window.since).map(({ no }) => [id, no] as const));
  const picked = seededSample(candidates, count, values.seed, ([id, no]) => `${id}#${no}`);
  const lines = query('the sample', SAMPLED, [JSON.stringify(picked)], sampleLinesOf);
  writeFileSync(path, `${lines.join('\n')}\n`, { mode: 0o600 });
  console.error(`thread drift: wrote ${lines.length} posts to label.`);
};

process.stdout.write(
  `# until ${new Date(until).toISOString()}${split === undefined ? '' : `, split ${new Date(split).toISOString()}`}, ${threads.length} threads, ${posts.length} posts with post 1\n${driftLines({ threads, posts, window, split, minPosts }).join('\n')}\n`,
);
if (sample !== undefined) writeSample(sample);
