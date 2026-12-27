// Does a post get easier to find when its thread title stands in the embedded text? (docs/development.md, "Measuring
// what a bot reads"; issue #214.)
//   pnpm context:embeddings --vectors <file>
// `<file>` keeps the vectors that scripts/context-eval/vectors.txt lacks. The first run fetches them: it needs
// CLOUDFLARE_ACCOUNT_ID and BOT2CH_CF_PROFILE, and sends only the made-up texts.
import { createHmac } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { entriesOf, textsOf, VARIANTS } from './context-eval/embedded-texts';
import type { Entry } from './context-eval/embedded-texts';
import { LONG_QUERIES, LONG_REPLY_THREADS } from './context-eval/long-replies';
import { LONGER_GROUPS, LONGER_QUERIES, LONGER_REPLY_THREADS } from './context-eval/longer-replies';
import { EVAL_QUERIES, QUERY_GROUPS } from './context-eval/queries';
import { rankAll, rankingReport } from './context-eval/rankings';
import type { Question } from './context-eval/rankings';
import { SEED_THREADS } from './context-eval/seed';
import { EXTRA_GROUPS, EXTRA_QUERIES, SHORT_REPLY_THREADS } from './context-eval/short-replies';
import { embedWithCF } from './context-eval/workers-ai';
import { EVAL_MODEL } from './lib/semantic-eval';
import { formatVectors, parseVectors, roundVector, vectorKey } from './lib/vector-file';
import type { VectorFile } from './lib/vector-file';

const COMMITTED = join(import.meta.dirname, 'context-eval/vectors.txt');
/** The one of apps/web/test/context-eval/cloudflare.config.ts. */
const PEPPER = 'context-eval-pepper';
/** As createTripHMAC of the server; a difference would show as texts that are not those of context:eval. */
const hmac = async (secret: string): Promise<Uint8Array> => createHmac('sha256', PEPPER).update(secret).digest();
const { values } = parseArgs({ options: { vectors: { type: 'string', default: '' } } });
const { CLOUDFLARE_ACCOUNT_ID: account = '', BOT2CH_CF_PROFILE: cfProfile = '' } = process.env;

const idOfKey = new Map(SEED_THREADS.flatMap(({ key: thread, posts }) => posts.map(({ key }, index) => [key, `${thread}#${index + 1}`] as const)));
const seededQuestions: readonly Question[] = EVAL_QUERIES.map(({ group, query, wanted }) => ({ group, query, wanted: wanted.map((key) => idOfKey.get(key) ?? key) }));

const readVectors = (file: string): VectorFile => (existsSync(file) ? parseVectors(readFileSync(file, 'utf8')) : new Map());
const missingIn = (vectors: VectorFile, texts: readonly string[]): readonly string[] => [...new Set(texts)].filter((text) => !vectors.has(vectorKey(EVAL_MODEL, text)));

const withMissing = async (known: VectorFile, texts: readonly string[]): Promise<VectorFile> => {
  const missing = missingIn(known, texts);
  if (missing.length === 0) return known;
  if (account === '' || cfProfile === '') throw new Error(`${missing.length} texts have no vector: set CLOUDFLARE_ACCOUNT_ID and BOT2CH_CF_PROFILE to fetch them`);
  const fetched = await embedWithCF(cfProfile)(missing);
  return new Map([...known, ...missing.map((text, index) => [vectorKey(EVAL_MODEL, text), roundVector(fetched[index] ?? [])] as const)]);
};

/** The vectors of `pnpm context:eval`; fails when the texts made here are not the ones its server embeds. */
const checkedVectors = (seeded: readonly Entry[]): VectorFile => {
  const committed = readVectors(COMMITTED);
  const unlike = missingIn(committed, [...seeded.flatMap((entry) => textsOf('title', entry)), ...EVAL_QUERIES.map(({ query }) => query)]);
  if (unlike.length > 0) throw new Error(`${unlike.length} texts are not those of context:eval, for example: ${unlike[0]?.slice(0, 80)}`);
  return committed;
};

const groups = [...QUERY_GROUPS, ...EXTRA_GROUPS];
const FIRST_SETS = [
  ...groups.map((group) => [group, [group]] as const),
  ['all', groups] as const,
  ['subject elsewhere: title, short, short-answer', ['title', 'short', 'short-answer']] as const,
  ['one among its kind: inside, corrected, repeated, record', ['inside', 'corrected', 'repeated', 'record']] as const,
];
const SECOND_SETS = LONGER_GROUPS.map((group) => [group, [group]] as const);
const FIRST_QUESTIONS: readonly Question[] = [...seededQuestions, ...EXTRA_QUERIES];

const compare = async (file: string): Promise<string> => {
  const seeded = await entriesOf(SEED_THREADS, hmac);
  const first = [...seeded, ...(await entriesOf(SHORT_REPLY_THREADS, hmac))];
  const second = [...first, ...(await entriesOf(LONGER_REPLY_THREADS, hmac))];
  const third = [...second, ...(await entriesOf(LONG_REPLY_THREADS, hmac))];
  const texts = [...VARIANTS.flatMap((variant) => third.flatMap((entry) => textsOf(variant, entry))), ...[...FIRST_QUESTIONS, ...LONGER_QUERIES, ...LONG_QUERIES].map(({ query }) => query)];
  const vectors = await withMissing(new Map([...readVectors(file), ...checkedVectors(seeded)]), texts);
  writeFileSync(file, formatVectors(vectors));
  const vectorOf = (text: string): readonly number[] => vectors.get(vectorKey(EVAL_MODEL, text)) ?? [];
  return [
    '## First set',
    rankingReport(rankAll(first, FIRST_QUESTIONS, vectorOf), first.length, FIRST_SETS),
    '## Second set',
    rankingReport(rankAll(second, LONGER_QUERIES, vectorOf), second.length, SECOND_SETS),
    '## Third set',
    rankingReport(rankAll(third, LONG_QUERIES, vectorOf), third.length, [['long', ['long']]]),
  ].join('\n\n');
};

const main = async (): Promise<number> => {
  const { vectors: file } = values;
  if (file === '') {
    console.error('--vectors <file> says where the fetched vectors are kept');
    return 2;
  }
  process.stdout.write(`${await compare(file)}\n`);
  return 0;
};

process.exitCode = await main();
