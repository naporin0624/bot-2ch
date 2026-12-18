// Fails when a tracked file holds a deployment-specific value (design spec §14). Run: pnpm check:deployment-values
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { scanText } from './lib/deployment-values';

const tracked = execFileSync('git', ['ls-files', '-z'], { encoding: 'utf8' })
  .split('\0')
  .filter((file) => file !== '');

const findings = tracked.flatMap((file) => scanText(file, readFileSync(file, 'utf8')));

for (const finding of findings) console.error(`${finding.file}:${finding.line}  ${finding.rule}  ${finding.match}`);

if (findings.length > 0) {
  console.error(`${findings.length} deployment-specific value(s) found. Move them to the BOT2CH_* environment variables, a secret or a placeholder.`);
  process.exit(1);
}
console.warn(`No deployment-specific values in ${tracked.length} tracked files.`);
