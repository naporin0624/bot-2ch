import { markdownTable, mean, percent, recallAt } from '../lib/context-eval';
import { cosine } from '../lib/semantic-eval';
import { textsOf, VARIANTS } from './embedded-texts';
import type { Entry, Variant } from './embedded-texts';

/** `wanted`: posts as `<thread key>#<number>`; one of them is enough. */
export type Question = { readonly group: string; readonly query: string; readonly wanted: readonly string[] };
type Ranked = { readonly question: Question; readonly ranks: Readonly<Record<Variant, number>> };
type VectorOf = (text: string) => readonly number[];

/** Two-sided sign test: how likely so uneven a split is when a change helps and harms equally often. */
export const signTest = (better: number, worse: number): number => {
  const n = better + worse;
  const choose = (k: number): number => Array.from({ length: k }).reduce<number>((acc, _, index) => (acc * (n - index)) / (index + 1), 1);
  const tail = Array.from({ length: Math.min(better, worse) + 1 }, (_, k) => choose(k)).reduce((sum, value) => sum + value, 0);
  return Math.min(1, (2 * tail) / 2 ** n);
};

/** Among all posts, each by its nearest vector; a tie counts against the wanted post. */
const rankOf = (posts: readonly { readonly id: string; readonly vectors: readonly (readonly number[])[] }[], asked: readonly number[], wanted: readonly string[]): number => {
  const scored = posts.map(({ id, vectors }) => ({ found: wanted.includes(id), score: Math.max(...vectors.map((vector) => cosine(asked, vector))) }));
  const best = Math.max(...scored.flatMap(({ found, score }) => (found ? [score] : [])));
  return scored.filter(({ found, score }) => !found && score >= best).length + 1;
};

export const rankAll = (entries: readonly Entry[], questions: readonly Question[], vectorOf: VectorOf): readonly Ranked[] => {
  const boards = VARIANTS.map((variant) => ({ variant, posts: entries.map((entry) => ({ id: entry.id, vectors: textsOf(variant, entry).map(vectorOf) })) }));
  return questions.map((question) => ({
    question,
    ranks: Object.fromEntries(boards.map(({ variant, posts }) => [variant, rankOf(posts, vectorOf(question.query), question.wanted)])) as Record<Variant, number>,
  }));
};

const summary = (ranks: readonly number[]): string => `${percent(recallAt(ranks, 5))} / ${percent(recallAt(ranks, 10))} / ${mean(ranks.map((rank) => 1 / rank)).toFixed(2)}`;

const change = (rows: readonly Ranked[], variant: Variant): string => {
  const better = rows.filter(({ ranks }) => ranks[variant] < ranks.bare).length;
  const worse = rows.filter(({ ranks }) => ranks[variant] > ranks.bare).length;
  return `+${better} −${worse}, p = ${signTest(better, worse).toFixed(4)}`;
};

/** `sets`: a name and the groups of questions it stands for. */
export const rankingReport = (rows: readonly Ranked[], posts: number, sets: readonly (readonly [string, readonly string[]])[]): string => {
  const others = VARIANTS.filter((variant) => variant !== 'bare');
  const named = sets.map(([name, groups]) => ({ name, of: rows.filter(({ question }) => groups.includes(question.group)) }));
  return [
    `${posts} posts, ${rows.length} questions; cells are recall@5 / recall@10 / MRR`,
    markdownTable(
      ['questions', ...VARIANTS],
      named.map(({ name, of }) => [`${name} (${of.length})`, ...VARIANTS.map((variant) => summary(of.map(({ ranks }) => ranks[variant])))]),
    ),
    markdownTable(
      ['questions that rank better / worse than `bare`', ...others],
      named.map(({ name, of }) => [name, ...others.map((variant) => change(of, variant))]),
    ),
    `<details><summary>Rank of the expected post, per question</summary>\n\n${markdownTable(
      ['group', 'question', ...VARIANTS],
      rows.map(({ question, ranks }) => [question.group, question.query, ...VARIANTS.map((variant) => ranks[variant])]),
    )}\n\n</details>`,
  ].join('\n\n');
};
