import { homedir } from 'node:os';

import { runFlush, type FlushDeps } from './flush.ts';
import { authorFor, loadIdentity, saveTrip } from './identity.ts';
import { createMCPClient } from './mcp.ts';
import { loadGate } from './runtime.ts';
import { createFileThreadCache } from './spool.ts';
import { runCommand } from './summarize.ts';

const MAX_BATCHES = 5;
const CALL_TIMEOUT_MS = 5000;
// Below spool's STALE_FLUSH_MS, so a child that hangs is gone before another flush may reclaim its batch.
const HARD_STOP_MS = 4 * 60_000;

const exit = (): never => process.exit(0);

process.on('uncaughtException', exit);
process.on('unhandledRejection', exit);
setTimeout(exit, HARD_STOP_MS).unref();

// A batch that posted or held nothing may have a newer one behind it; a failure waits for the next Stop.
const flushBatches = async (deps: FlushDeps, left: number): Promise<void> => {
  if (left === 0) return;
  const outcome = await runFlush(deps);
  if (outcome.kind === 'posted' && outcome.trip !== null) await saveTrip(deps.dataDir, outcome.trip);
  if (outcome.kind === 'posted' || outcome.kind === 'empty') await flushBatches(deps, left - 1);
};

const main = async (): Promise<void> => {
  const [sessionID, cwd, model] = process.argv.slice(2);
  if (sessionID === undefined || cwd === undefined) return;
  const gate = await loadGate(process.env, homedir(), cwd);
  if (gate.kind !== 'recorded') return;
  const identity = await loadIdentity(gate.dataDir, gate.config.secret);
  if (!identity.ok) return;
  await flushBatches(
    {
      dataDir: gate.dataDir,
      sessionID,
      client: createMCPClient(gate.config, fetch, CALL_TIMEOUT_MS),
      board: gate.config.board,
      author: authorFor(gate.config.name, identity.value.secret, gate.agent),
      key: gate.key,
      cache: createFileThreadCache(gate.dataDir),
      meta: { sessionID, agent: gate.agent, model: model === undefined || model === '' ? null : model },
      summarizer: gate.config.summarizer,
      run: runCommand,
      now: Date.now,
    },
    MAX_BATCHES,
  );
};

await main();
exit();
