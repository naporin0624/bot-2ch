import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import type { Embed } from './model';
import { EVAL_MODEL, vectorsIn } from '../lib/semantic-eval';

const WEB = join(import.meta.dirname, '../../apps/web');
const BATCH = 50;

/** The model through the `cf` CLI and one of its auth profiles; the account comes from CLOUDFLARE_ACCOUNT_ID. */
export const embedWithCF =
  (profile: string): Embed =>
  async (texts) =>
    Array.from({ length: Math.ceil(texts.length / BATCH) }, (_, index) => texts.slice(index * BATCH, (index + 1) * BATCH)).flatMap((text) => {
      const { status, stdout, stderr } = spawnSync('pnpm', ['-s', 'exec', 'cf', 'ai', 'run', EVAL_MODEL, '--profile', profile, '--quiet', '--body', JSON.stringify({ text })], {
        cwd: WEB,
        encoding: 'utf8',
        maxBuffer: 64 * 1024 * 1024,
      });
      const vectors = status === 0 ? vectorsIn({ result: JSON.parse(stdout) }, text.length) : undefined;
      if (vectors === undefined) throw new Error(`${EVAL_MODEL} did not answer ${text.length} vectors: ${stderr.slice(0, 500)}`);
      return vectors;
    });
