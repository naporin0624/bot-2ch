import { homedir } from 'node:os';

import { BATCH_WINDOW_MS, flushBatches } from './flush-batches.ts';
import { runFlush } from './flush.ts';
import { authorFor, loadIdentity, saveTrip } from './identity.ts';
import { writeLastFlushSync } from './last-flush-node.ts';
import { createFlushLog, lastFlushOf, stopReasonOf, writeLastFlush, type FlushEnd } from './last-flush.ts';
import { createMCPClient } from './mcp.ts';
import { createNodeProcess, nodeFS } from './platform-node.ts';
import { dataDirOf, FLUSH_GIT_TIMEOUT_MS, loadGate, type Gate } from './runtime.ts';
import { createFileThreadCache } from './spool.ts';
import { claudeSummarizer } from './summarize.ts';

const CALL_TIMEOUT_MS = 5000;
// Below spool's STALE_FLUSH_MS, so a child that hangs is gone before another flush may reclaim its batch.
const HARD_STOP_MS = 4 * 60_000;

const startedAt = Date.now();
const runner = createNodeProcess();
const sessionArg = process.argv[2];

// Only a stop forces the exit. A run that ends lets the event loop drain: on Windows a process.exit made while fetch's
// handles are still closing aborts Node (0xC0000409).
// Best effort: a record that cannot be written must not keep a dying child alive.
const stopWith = (reason: string): never => {
  runner.killAll();
  writeLastFlushSync(dataDirOf(process.env, homedir()), lastFlushOf({ kind: 'stopped', reason }, new Date(), sessionArg, 'flush-child'));
  return process.exit(0);
};

process.on('uncaughtException', (thrown) => stopWith(stopReasonOf(thrown, false)));
process.on('unhandledRejection', (thrown) => stopWith(stopReasonOf(thrown, false)));
setTimeout(() => stopWith(stopReasonOf(undefined, true)), HARD_STOP_MS).unref();

const flushRecorded = async (gate: Extract<Gate, { readonly kind: 'recorded' }>, sessionID: string): Promise<FlushEnd> => {
  const identity = await loadIdentity(nodeFS, gate.dataDir, gate.config.secret, gate.agent);
  if (!identity.ok) return { kind: 'identityFailed', key: gate.key, error: identity.error };
  const log = createFlushLog();
  const deps = {
    fs: nodeFS,
    dataDir: gate.dataDir,
    sessionID,
    client: log.watch(createMCPClient(gate.config, { fs: nodeFS, home: homedir(), dataDir: gate.dataDir, fetchFn: fetch, timeoutMS: CALL_TIMEOUT_MS, now: Date.now })),
    board: gate.config.board,
    author: authorFor(gate.config.name, identity.value.secret, gate.agent),
    key: gate.key,
    cache: createFileThreadCache(nodeFS, gate.dataDir, gate.config.board),
    agent: gate.agent,
    home: homedir(),
    summarizer: gate.config.summarizer,
    summarize: claudeSummarizer(runner.run, process.env, nodeFS),
    now: Date.now,
  };
  await flushBatches({
    flush: log.track(() => runFlush(deps)),
    saveTrip: (trip) => saveTrip(nodeFS, gate.dataDir, identity.value.secret, gate.agent, trip),
    now: Date.now,
    startedAt,
    windowMS: BATCH_WINDOW_MS,
  });
  return log.endOf(gate.key);
};

// A git that failed leaves the spool alone: the batch goes out at the next Stop.
const flushIn = async (sessionID: string, cwd: string): Promise<FlushEnd> => {
  const gate = await loadGate({ run: runner.run, fs: nodeFS, now: Date.now, outside: homedir() }, process.env, homedir(), cwd, undefined, { gitTimeoutMS: FLUSH_GIT_TIMEOUT_MS });
  return gate.kind === 'recorded' ? flushRecorded(gate, sessionID) : { kind: 'gateClosed', gate };
};

const main = async (): Promise<void> => {
  const [sessionID, cwd] = process.argv.slice(2);
  const end = sessionID === undefined || cwd === undefined ? { kind: 'badArgs' as const } : await flushIn(sessionID, cwd);
  await writeLastFlush(nodeFS, dataDirOf(process.env, homedir()), lastFlushOf(end, new Date(), sessionID, 'flush-child'));
};

process.exitCode = 0;
await main();
