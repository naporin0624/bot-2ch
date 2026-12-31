// Prints how deep replies go, how long posts are and how threads branch, per thread and per week. Numbers only.
// Read-only. Run: pnpm -s -w drift:measure, with the deploy env file loaded. docs/development.md lists the options.
import { spawnSync } from 'node:child_process';
import { lstatSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { maskValues } from './lib/d1-usage';
import { newFileOutside } from './lib/new-file-outside';
import { timeOf } from './lib/rfc-3339';
import { seededSample } from './lib/seeded-sample';
import { type PostRow, authorsOf, countOf, driftLines, headerLine, measureThreads, postsOf, sampleLinesOf, threadsOf } from './lib/thread-drift';
import { AUTHORS, POST_COUNT, POSTS, SAMPLED, THREADS } from './lib/thread-drift-sql';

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
    since: { type: 'string' },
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
const asked = values.since === undefined ? undefined : timeArgument('since', values.since);
const since = asked ?? 0;
const split = values.split === undefined ? undefined : timeArgument('split', values.split);
const minPosts = countArgument('min-posts', values['min-posts']);
if (since >= until) fail('--since must be before --until.');
if (split !== undefined && (split <= since || split >= until)) fail('--split must be between --since and --until.');

/** The sample holds text of the board, so it never lands in a git repository, this one or another. */
const samplePath = (): string => {
  const { status, stdout } = spawnSync('git', ['worktree', 'list', '--porcelain'], { cwd: import.meta.dirname, encoding: 'utf8' });
  if (status !== 0) return fail('git cannot list the worktrees of this repository.');
  const roots = stdout.split('\n').flatMap((line) => (line.startsWith('worktree ') ? [line.slice('worktree '.length)] : []));
  const path = newFileOutside(values['sample-to'] ?? fail('--sample needs --sample-to <file outside every git repository>.'), roots);
  if (path === undefined) return fail('--sample-to must be in a folder that exists, outside every git repository.');
  return lstatSync(path, { throwIfNoEntry: false }) !== undefined ? fail('--sample-to is there already; it is not overwritten.') : path;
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

/** `label` stands for the call in errors. Every `sql` is one of ./lib/thread-drift-sql. */
const query = <T>(label: string, sql: string, params: readonly unknown[], read: (response: unknown) => T | undefined): T => {
  const { status, stdout, stderr } = spawnSync('pnpm', ['-s', 'exec', 'cf', 'd1', 'query', databaseID, '--profile', profile, '--body', JSON.stringify({ sql, params: params.map(String) })], {
    cwd: join(import.meta.dirname, '../apps/web'),
    encoding: 'utf8',
    maxBuffer: MAX_ANSWER_BYTES,
  });
  if (status !== 0) return fail(`reading ${label} failed.\n${maskValues(stderr ?? '', process.env)}`);
  return read(parseJSON(stdout)) ?? fail(`D1 answered ${label} in a form this script cannot read. If somebody posted meanwhile, run it again.`);
};

const threads = query('the threads', THREADS, [until, JSON.stringify(values.thread), JSON.stringify(values.board), JSON.stringify(values['exclude-board'])], threadsOf);
if (threads.length === 0) fail('no thread matches.');
const threadIDs = JSON.stringify(threads.map(({ id }) => id));

const authors = query('the authors', AUTHORS, [until, threadIDs], authorsOf);
const authorSeqs = JSON.stringify(authors.map(({ firstSeq }) => firstSeq));
const expected = authors.reduce((sum, { posts: written }) => sum + written, 0);

const postsAfter = (threadID: string, no: number): readonly PostRow[] => {
  const page = query('the posts', POSTS, [until, threadIDs, threadID, no, PAGE, authorSeqs], postsOf);
  const last = page.at(-1);
  return last === undefined || page.length < PAGE ? page : [...page, ...postsAfter(last.threadID, last.no)];
};

const posts = postsAfter('', 0);
// A post deleted between two pages would leave the numbers of one moment beside those of another.
if (posts.length !== expected || query('the number of posts', POST_COUNT, [until, threadIDs], countOf) !== expected) fail(`read ${posts.length} posts of ${expected}. Run it again.`);

const first = threads.reduce((earliest, { createdAt }) => Math.min(earliest, createdAt), until);
const window = { since: Math.max(since, first), until };
if (window.since >= window.until) fail('no thread started before --until.');

const writeSample = ({ count, path }: { readonly count: number; readonly path: string }): void => {
  const candidates = measureThreads(threads, posts, split).flatMap(({ id, measured }) => measured.filter(({ createdAt }) => createdAt >= window.since).map(({ no }) => [id, no] as const));
  const picked = seededSample(candidates, count, values.seed, ([id, no]) => `${id}#${no}`);
  const lines = query('the sample', SAMPLED, [JSON.stringify(picked)], sampleLinesOf);
  writeFileSync(path, `${lines.join('\n')}\n`, { flag: 'wx', mode: 0o600 });
  console.error(`thread drift: wrote ${lines.length} posts to label.`);
};

const report = { threads, posts, window, split, minPosts };
process.stdout.write(`${[headerLine({ ...report, since: asked }), ...driftLines(report)].join('\n')}\n`);
if (sample !== undefined) writeSample(sample);
