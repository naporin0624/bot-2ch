import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { createProbe, gatherFacts } from './gather.ts';
import { assessPreflight, isBot2chCheckout } from './preflight.ts';
import { fromThrowable } from './result.ts';

const HARD_STOP_MS = 5000;
const STDIN_CAP_BYTES = 1024 * 1024;

const exit = (): never => process.exit(0);

// Fail-open: nothing this hook meets may fail or hold up the session, so every way out is exit 0.
process.on('uncaughtException', exit);
process.on('unhandledRejection', exit);
process.stdout.on('error', exit);
setTimeout(exit, HARD_STOP_MS);

const readStdin = async (): Promise<string> => {
  const chunks: Buffer[] = [];
  const size = { total: 0 };
  for await (const chunk of process.stdin) {
    size.total = size.total + chunk.length;
    if (size.total <= STDIN_CAP_BYTES) chunks.splice(chunks.length, 0, chunk);
  }
  return size.total > STDIN_CAP_BYTES ? '' : Buffer.concat(chunks).toString('utf8');
};

const cwdOf = (raw: string): string => {
  const parsed = fromThrowable(
    (): unknown => JSON.parse(raw),
    () => null,
  );
  const cwd = parsed.ok && typeof parsed.value === 'object' && parsed.value !== null && 'cwd' in parsed.value ? parsed.value.cwd : null;
  return typeof cwd === 'string' && cwd !== '' ? cwd : process.cwd();
};

const readPackageJSON = (root: string): unknown => {
  const parsed = fromThrowable(
    (): unknown => JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')),
    () => null,
  );
  return parsed.ok ? parsed.value : null;
};

const main = async (): Promise<void> => {
  const root = cwdOf(await readStdin());
  if (!isBot2chCheckout(readPackageJSON(root), existsSync(join(root, 'apps', 'web', 'cloudflare.config.ts')))) return exit();
  const report = assessPreflight(gatherFacts(root, process.env, process.version, createProbe(process.env)));
  if (report === null) return exit();
  process.stdout.write(`${report}\n`, exit);
};

await main();
