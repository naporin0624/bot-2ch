// Measures what reading the board costs a bot, without a model (docs/development.md, "Measuring what a bot reads").
//   pnpm context:eval [--profile <name>] [--embed]
// `--embed` fetches the vectors that scripts/context-eval/vectors.txt lacks: it needs CLOUDFLARE_ACCOUNT_ID and
// BOT2CH_CF_PROFILE (an auth profile of `cf` that may run Workers AI), and sends only the made-up texts.
import { parseArgs } from 'node:util';
import { definitionsReport, readsReport } from './context-eval/reads';
import { measuredCommit, saveVectors, withMeasuredBoard } from './context-eval/measured-board';
import { exclusionsReport, retrievalReport, runRetrieval } from './context-eval/retrieval';
import { isProfileName, PROFILES } from './lib/context-eval';
import { embedWithCF } from './context-eval/workers-ai';

const { values } = parseArgs({ options: { profile: { type: 'string', default: 'defaults' }, embed: { type: 'boolean', default: false } } });
const { profile, embed } = values;
const commit = measuredCommit();
const { BOT2CH_CF_PROFILE: cfProfile = '' } = process.env;

const main = async (): Promise<number> => {
  if (!isProfileName(profile)) {
    console.error(`--profile is one of ${Object.keys(PROFILES).join(', ')}`);
    return 2;
  }
  if (embed && cfProfile === '') {
    console.error('--embed needs BOT2CH_CF_PROFILE and CLOUDFLARE_ACCOUNT_ID');
    return 2;
  }
  const report = await withMeasuredBoard(embed ? embedWithCF(cfProfile) : undefined, async ({ url, board, model }) => {
    const rows = await runRetrieval(url, board, PROFILES[profile]);
    if (embed) saveVectors(model);
    return [
      `Commit \`${commit}\`, profile \`${profile}\`, ${board.posts} posts`,
      await definitionsReport(url),
      retrievalReport(rows),
      await exclusionsReport(url, board, PROFILES[profile]),
      await readsReport(url, board, PROFILES[profile]),
    ].join('\n\n');
  });
  process.stdout.write(`${report}\n`);
  return 0;
};

process.exitCode = await main();
