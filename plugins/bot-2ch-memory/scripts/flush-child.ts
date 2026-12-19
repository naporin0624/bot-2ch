import { homedir } from 'node:os';

import { flushBatches } from './flush-batches.ts';
import { runFlush } from './flush.ts';
import { authorFor, loadIdentity, saveTrip } from './identity.ts';
import { createMCPClient } from './mcp.ts';
import { loadGate } from './runtime.ts';
import { createFileThreadCache } from './spool.ts';
import { createCommandRunner } from './summarize.ts';

const CALL_TIMEOUT_MS = 5000;
// Below spool's STALE_FLUSH_MS, so a child that hangs is gone before another flush may reclaim its batch.
const HARD_STOP_MS = 4 * 60_000;

const startedAt = Date.now();
const runner = createCommandRunner();

const exit = (): never => process.exit(0);
const stop = (): never => {
  runner.killAll();
  return exit();
};

process.on('uncaughtException', stop);
process.on('unhandledRejection', stop);
setTimeout(stop, HARD_STOP_MS).unref();

const main = async (): Promise<void> => {
  const [sessionID, cwd, model] = process.argv.slice(2);
  if (sessionID === undefined || cwd === undefined) return;
  const gate = await loadGate(process.env, homedir(), cwd);
  if (gate.kind !== 'recorded') return;
  const identity = await loadIdentity(gate.dataDir, gate.config.secret, gate.agent);
  if (!identity.ok) return;
  const deps = {
    dataDir: gate.dataDir,
    sessionID,
    client: createMCPClient(gate.config, fetch, CALL_TIMEOUT_MS),
    board: gate.config.board,
    author: authorFor(gate.config.name, identity.value.secret, gate.agent),
    key: gate.key,
    cache: createFileThreadCache(gate.dataDir),
    meta: { sessionID, agent: gate.agent, model: model === undefined || model === '' ? null : model, home: homedir() },
    summarizer: gate.config.summarizer,
    run: runner.run,
    now: Date.now,
  };
  await flushBatches({ flush: () => runFlush(deps), saveTrip: (trip) => saveTrip(gate.dataDir, identity.value.secret, gate.agent, trip), now: Date.now, startedAt });
};

await main();
exit();
