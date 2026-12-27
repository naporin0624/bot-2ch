import { callOrThrow } from './client';
import { estimateTokens, markdownTable, mean, nearIdentical, percent, rankOf, recallAt, withProfile } from '../lib/context-eval';
import type { PostRef, Profile } from '../lib/context-eval';
import type { SeededBoard } from './board';
import { EVAL_QUERIES, EXCLUSIONS, QUERY_GROUPS } from './queries';
import type { EvalQuery } from './queries';

export const MODES = ['keyword', 'semantic', 'hybrid'] as const;
type Mode = (typeof MODES)[number];

type Hit = PostRef & { readonly excerpt: string; readonly similar?: { readonly count: number } };
type SearchAnswer = { readonly hits: readonly Hit[]; readonly fallback?: string };
type Row = {
  readonly mode: Mode;
  readonly question: EvalQuery;
  readonly rank: number | undefined;
  readonly hits: number;
  readonly posts: number;
  readonly similar: number;
  readonly chars: number;
  readonly tokens: number;
};

/** An answer by keyword to a semantic question is no measurement of either. */
const searchOnce = async (url: string, board: SeededBoard, profile: Profile, mode: Mode, question: EvalQuery, filters: object = {}): Promise<Row> => {
  const text = await callOrThrow(url, 'search', withProfile(profile, 'search', { query: question.query, mode, ...filters }));
  const { hits, fallback } = JSON.parse(text) as SearchAnswer;
  if (fallback !== undefined) throw new Error(`"${question.query}" was answered by ${fallback}`);
  return {
    mode,
    question,
    rank: rankOf(hits, question.wanted.map(board.post)),
    hits: hits.length,
    posts: hits.length + hits.reduce((sum, { similar }) => sum + (similar?.count ?? 0), 0),
    similar: nearIdentical(hits.map(({ excerpt }) => excerpt)),
    chars: text.length,
    tokens: estimateTokens(text),
  };
};

export const runRetrieval = async (url: string, board: SeededBoard, profile: Profile): Promise<readonly Row[]> => {
  let rows: readonly Row[] = [];
  for (const mode of MODES) for (const question of EVAL_QUERIES) rows = [...rows, await searchOnce(url, board, profile, mode, question)];
  return rows;
};

const ranksOf = (rows: readonly Row[]) => rows.map(({ rank }) => rank);
const average = (values: readonly number[]): string => Math.round(mean(values)).toLocaleString('en-US');
const inMode = (rows: readonly Row[], mode: Mode): readonly Row[] => rows.filter((row) => row.mode === mode);

export const retrievalReport = (rows: readonly Row[]): string => {
  const totals = MODES.map((mode) => {
    const of = inMode(rows, mode);
    return [
      mode,
      percent(recallAt(ranksOf(of), 5)),
      percent(recallAt(ranksOf(of), 10)),
      mean(of.map(({ hits }) => hits)).toFixed(1),
      mean(of.map(({ posts }) => posts)).toFixed(1),
      mean(of.map(({ similar }) => similar)).toFixed(1),
      average(of.map(({ chars }) => chars)),
      average(of.map(({ tokens }) => tokens)),
    ];
  });
  const groups = QUERY_GROUPS.map((group) => {
    const of = rows.filter(({ question }) => question.group === group);
    return [`${group} (${of.length / MODES.length})`, ...MODES.map((mode) => [5, 10].map((depth) => percent(recallAt(ranksOf(inMode(of, mode)), depth))).join(' / '))];
  });
  const questions = EVAL_QUERIES.map((question) => [question.query, ...MODES.map((mode) => rows.find((row) => row.mode === mode && row.question === question)?.rank ?? '–')]);
  return [
    markdownTable(['search', 'recall@5', 'recall@10', 'hits per page', 'posts named per page', 'near-identical per page', 'characters per page', 'tokens (estimate)'], totals),
    markdownTable(['recall@5 / @10 by kind of question', ...MODES], groups),
    `<details><summary>Rank of the expected post, per question</summary>\n\n${markdownTable(['question', ...MODES], questions)}\n\n</details>`,
  ].join('\n\n');
};

const crowdedRow = async (url: string, board: SeededBoard, profile: Profile, mode: Mode, name: string, filters: object): Promise<readonly string[]> => {
  let rows: readonly Row[] = [];
  for (const question of EVAL_QUERIES.filter(({ group }) => group === 'crowded')) rows = [...rows, await searchOnce(url, board, profile, mode, question, filters)];
  return [
    mode,
    name,
    rows.map(({ rank }) => rank ?? '–').join(', '),
    mean(rows.map(({ hits }) => hits)).toFixed(1),
    mean(rows.map(({ posts }) => posts)).toFixed(1),
    mean(rows.map(({ similar }) => similar)).toFixed(1),
    average(rows.map(({ chars }) => chars)),
    average(rows.map(({ tokens }) => tokens)),
  ];
};

/** The `crowded` questions as they are, and without the boards and authors of EXCLUSIONS. */
export const exclusionsReport = async (url: string, board: SeededBoard, profile: Profile): Promise<string> => {
  const excluded = { exclude_board: EXCLUSIONS.boards, exclude_trip: EXCLUSIONS.authors.map((author) => board.withTrips(`{trip:${author}}`)) };
  let rows: readonly (readonly string[])[] = [];
  for (const mode of MODES)
    for (const [name, filters] of [['nothing', {}] as const, ['2 boards, 2 trips', excluded] as const]) rows = [...rows, await crowdedRow(url, board, profile, mode, name, filters)];
  return markdownTable(
    ['`crowded` questions', 'left out', 'rank of the expected posts', 'hits per page', 'posts named per page', 'near-identical per page', 'characters per page', 'tokens (estimate)'],
    rows,
  );
};
