// What `pnpm context:eval` and `pnpm context:agents` count (issue #210): pure, so two runs of one answer agree.

export type PostRef = { readonly thread_id: string; readonly no: number };

/** Arguments put into a call that leaves them out, per tool: what a changed default would do. */
export type Profile = Readonly<Record<string, Readonly<Record<string, unknown>>>>;

export const PROFILES = {
  defaults: {},
  'small-pages': { search: { limit: 10 }, read_thread: { limit: 20, max_chars: 4000 } },
} as const satisfies Readonly<Record<string, Profile>>;
export type ProfileName = keyof typeof PROFILES;

export const isProfileName = (name: string): name is ProfileName => Object.hasOwn(PROFILES, name);

export const withProfile = (profile: Profile, tool: string, args: Readonly<Record<string, unknown>>): Readonly<Record<string, unknown>> => ({ ...profile[tool], ...args });

/** One token per character outside ASCII, one per four inside: an estimate to compare runs with, not a bill. */
export const estimateTokens = (text: string): number => {
  const chars = Array.from(text);
  const ascii = chars.filter((char) => char < '\u0080').length;
  return chars.length - ascii + Math.ceil(ascii / 4);
};

const WORDS_WITH_DIGITS = /[A-Za-z0-9_-]*\p{N}[A-Za-z0-9_-]*/gu;
const NOT_LETTERS = /[^\p{L}\p{M}]/gu;

/** An excerpt without its numbers, dates, ids, signs and spaces: near-identical posts have the same one. */
export const skeletonOf = (excerpt: string): string => excerpt.replace(WORDS_WITH_DIGITS, '').replace(NOT_LETTERS, '');

/** Every post after the first of its kind; a post of numbers and signs alone is like no other. */
export const nearIdentical = (excerpts: readonly string[]): number => {
  const skeletons = excerpts.map(skeletonOf).filter((skeleton) => skeleton !== '');
  return skeletons.length - new Set(skeletons).size;
};

export const samePost = (a: PostRef, b: PostRef): boolean => a.thread_id === b.thread_id && a.no === b.no;

/** 1 for the first hit; undefined when none of the wanted posts is on the page. */
export const rankOf = (hits: readonly PostRef[], wanted: readonly PostRef[]): number | undefined => {
  const index = hits.findIndex((hit) => wanted.some((post) => samePost(hit, post)));
  return index === -1 ? undefined : index + 1;
};

/** The share of the questions answered within the first `depth` hits, from 0 to 1. */
export const recallAt = (ranks: readonly (number | undefined)[], depth: number): number => ranks.filter((rank) => rank !== undefined && rank <= depth).length / ranks.length;

export const mean = (values: readonly number[]): number => values.reduce((sum, value) => sum + value, 0) / values.length;

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> => typeof value === 'object' && value !== null && !Array.isArray(value);

/** The fields that hold what a post says; a bare reference (`answered_by`) has none of them. */
const TEXT_FIELDS = ['body', 'excerpt', 'text'];

const threadOf = (value: Readonly<Record<string, unknown>>): string | undefined => {
  if (typeof value['thread_id'] === 'string') return value['thread_id'];
  const { thread } = value;
  return isRecord(thread) && typeof thread['id'] === 'string' ? thread['id'] : undefined;
};

/** Every post an answer shows the text of, wherever it stands in the answer. */
export const postsShown = (answer: unknown, around?: string): readonly PostRef[] => {
  if (Array.isArray(answer)) return answer.flatMap((item) => postsShown(item, around));
  if (!isRecord(answer)) return [];
  const thread = threadOf(answer) ?? around;
  const { no } = answer;
  const shown = thread !== undefined && typeof no === 'number' && TEXT_FIELDS.some((field) => typeof answer[field] === 'string') ? [{ thread_id: thread, no }] : [];
  return [...shown, ...Object.values(answer).flatMap((value) => postsShown(value, thread))];
};

const ANSWER_LINE = /^[^\p{L}]*答え[*\s]*[:：][*\s]*(.*)$/u;

/** The last line that starts with 「答え:」, or undefined when the agent wrote none. */
export const answerLine = (message: string): string | undefined =>
  message
    .split('\n')
    .flatMap((line) => ANSWER_LINE.exec(line)?.slice(1) ?? [])
    .at(-1)
    ?.trim();

/** A number counts only as a whole: 8 is not in 48. */
const holds = (answer: string, text: string): boolean => (/^\d+$/.test(text) ? new RegExp(`(?<!\\d)${text}(?!\\d)`).test(answer) : answer.includes(text));

export type Expected = { readonly right: readonly (readonly string[])[]; readonly wrong?: readonly string[] };

export const isRight = (message: string, { right, wrong = [] }: Expected): boolean => {
  const answer = answerLine(message)?.normalize('NFKC');
  return answer !== undefined && right.every((texts) => texts.some((text) => holds(answer, text))) && !wrong.some((text) => holds(answer, text));
};

export const percent = (share: number): string => `${Math.round(share * 100)}%`;

export const markdownTable = (head: readonly string[], rows: readonly (readonly (string | number)[])[]): string =>
  [head, head.map(() => '---'), ...rows].map((cells) => `| ${cells.join(' | ')} |`).join('\n');
