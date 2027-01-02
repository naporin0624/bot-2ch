import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';

import { readCheckout, readView } from './checkout-git.ts';
import { saveSince } from './cursor.ts';
import { parseHookInput, sessionMetaOf, toLastEvent, toPromptEvent, toToolEvents, type HookInput, type SpoolEvent } from './events.ts';
import { spawnFlush } from './flush-spawn.ts';
import { createMCPClient } from './mcp.ts';
import { detectAgent } from './config.ts';
import { createNodeProcess, nodeFS, nodeRealPath } from './platform-node.ts';
import { PROJECT_CACHE_MS } from './project-cache.ts';
import { gitBudgetOf } from './project.ts';
import { canPageAt, recallTimeoutMS, SESSION_START_STOP_MS } from './recall-budget.ts';
import { notRecordedNotice, unapprovedNotice } from './recall.ts';
import { isRecallSource, loadGate, type Gate } from './runtime.ts';
import { recallFor, type RecallOutput } from './session-start.ts';
import { appendEvent, appendMeta, createFileThreadCache } from './spool.ts';
import type { Place } from './events.ts';

type Recorded = Extract<Gate, { readonly kind: 'recorded' }>;

type Cursor = NonNullable<RecallOutput['cursor']> & { readonly dataDir: string };

/** What the hook prints, and the mentions cursor to save once it is printed. */
type Output = { readonly text: string; readonly cursor: Cursor | null };

const STDIN_CAP_BYTES = 2 * 1024 * 1024;
const HARD_STOP_MS = 4000;
// After the output: unref'd, it fires only when a handle still holds the loop, long after fetch's handles closed.
const LINGER_MS = 1500;
const LOGIN_SCRIPT = fileURLToPath(new URL('./login.ts', import.meta.url));
const APPROVE_SCRIPT = fileURLToPath(new URL('./approve.ts', import.meta.url));
const NOTHING: Output = { text: '', cursor: null };
const io = { run: createNodeProcess().run, fs: nodeFS, now: Date.now, outside: homedir() };

// A run ends by letting the event loop drain: on Windows a process.exit made while fetch's handles are still closing
// aborts Node (0xC0000409). The unref'd hard stop forces the exit only when something still holds the loop open.
const forceExit = (): never => process.exit(0);
const ignore = (): void => undefined;

// Fail-open: nothing this hook meets may fail or hold up the agent, so every way out is exit 0.
process.exitCode = 0;
process.on('uncaughtException', ignore);
process.on('unhandledRejection', ignore);
process.stdout.on('error', ignore);
const startedAt = Date.now();
let hardStop = setTimeout(forceExit, HARD_STOP_MS).unref();

// SessionStart has a 10 s hook timeout and the recall needs the room; every other event stays at 4 s.
const extendForSessionStart = (): void => {
  clearTimeout(hardStop);
  hardStop = setTimeout(forceExit, SESSION_START_STOP_MS - (Date.now() - startedAt)).unref();
};

type Read = { readonly chunks: readonly Buffer[]; readonly size: number };

// Past the cap the rest is still drained, so the writer never sees a closed pipe.
const drain = async (chunks: AsyncIterator<Buffer>, read: Read): Promise<Read> => {
  const next = await chunks.next();
  if (next.done === true) return read;
  const size = read.size + next.value.length;
  return drain(chunks, size > STDIN_CAP_BYTES ? { chunks: [], size } : { chunks: [...read.chunks, next.value], size });
};

const readStdin = async (): Promise<string | null> => {
  const read = await drain(process.stdin[Symbol.asyncIterator](), { chunks: [], size: 0 });
  return read.size > STDIN_CAP_BYTES ? null : Buffer.concat(read.chunks).toString('utf8');
};

const appendAll = async (gate: Recorded, sessionID: string, events: readonly SpoolEvent[]): Promise<void> => {
  const [first, ...rest] = events;
  if (first === undefined) return;
  await appendEvent(nodeFS, gate.dataDir, sessionID, gate.key, first);
  await appendAll(gate, sessionID, rest);
};

const msLeftBefore = (stopMS: number): number => startedAt + stopMS - Date.now();

const recall = async (gate: Recorded): Promise<Output> => {
  const client = createMCPClient(gate.config, { fs: nodeFS, home: homedir(), dataDir: gate.dataDir, fetchFn: fetch, timeoutMS: () => recallTimeoutMS(startedAt, Date.now()), now: Date.now });
  const recalled = await recallFor({
    fs: nodeFS,
    canPage: () => canPageAt(startedAt, Date.now()),
    viewOf: async (checkouts) => readView(io, gate.root, checkouts, gitBudgetOf(process.env, msLeftBefore(SESSION_START_STOP_MS))),
    config: gate.config,
    agent: gate.agent,
    key: gate.key,
    dataDir: gate.dataDir,
    client,
    cache: createFileThreadCache(nodeFS, gate.dataDir, gate.config.board),
    home: homedir(),
    loginScript: LOGIN_SCRIPT,
  });
  return { text: recalled.text, cursor: recalled.cursor === null ? null : { ...recalled.cursor, dataDir: gate.dataDir } };
};

const sessionStart = async (gate: Gate, input: HookInput): Promise<Output> => {
  switch (gate.kind) {
    case 'off':
    case 'unknown':
    case 'insecureDir':
      return NOTHING;
    case 'notRecorded':
      return { text: notRecordedNotice(gate.key), cursor: null };
    case 'unapproved':
      return { text: unapprovedNotice(gate.key, APPROVE_SCRIPT, gate.dataDir), cursor: null };
    case 'recorded':
      return isRecallSource(input.source) ? recall(gate) : NOTHING;
    default: {
      const _exhaustive: never = gate;
      return _exhaustive;
    }
  }
};

const checkoutEvents = async (cwd: string): Promise<readonly SpoolEvent[]> => {
  const checkout = await readCheckout(io, cwd, gitBudgetOf(process.env, msLeftBefore(HARD_STOP_MS)));
  return checkout === null ? [] : [{ kind: 'checkout', ...checkout }];
};

const record = async (gate: Recorded, input: HookInput): Promise<void> => {
  const place: Place = { root: gate.root, home: homedir(), realPath: nodeRealPath };
  switch (input.hook_event_name) {
    case 'UserPromptSubmit': {
      await appendAll(gate, input.session_id, [toPromptEvent(input, place) ?? []].flat());
      await appendMeta(nodeFS, gate.dataDir, gate.key, sessionMetaOf(input, gate.agent));
      return undefined;
    }
    case 'PostToolUse':
      return appendAll(gate, input.session_id, toToolEvents(input, place));
    case 'Stop': {
      // stop_hook_active is ignored: this hook never blocks a stop, so it cannot loop.
      await appendAll(gate, input.session_id, [...(await checkoutEvents(input.cwd)), toLastEvent(input, place) ?? []].flat());
      await appendMeta(nodeFS, gate.dataDir, gate.key, sessionMetaOf(input, gate.agent));
      spawnFlush(input.session_id, input.cwd);
      return undefined;
    }
    default:
      return undefined;
  }
};

const handle = async (input: HookInput): Promise<Output> => {
  // SessionStart asks git and refreshes the cache that the session's other events read.
  const gate = await loadGate(io, process.env, homedir(), input.cwd, input.hook_event_name === 'SessionStart' ? 0 : PROJECT_CACHE_MS);
  if (input.hook_event_name === 'SessionStart') return sessionStart(gate, input);
  if (gate.kind === 'recorded') await record(gate, input);
  return NOTHING;
};

/** Whether the host took the text: on EPIPE it stopped reading, so the mentions in it were never shown. */
const written = async (text: string): Promise<boolean> =>
  new Promise((resolve) => {
    process.stdout.write(text, (error) => resolve(error === undefined || error === null));
  });

const emit = async (output: Output): Promise<void> => {
  if (output.text === '') return;
  clearTimeout(hardStop);
  const shown = await written(`${output.text}\n`);
  if (shown && output.cursor !== null) await saveSince(nodeFS, output.cursor.dataDir, output.cursor.trip, output.cursor.since);
  setTimeout(forceExit, LINGER_MS).unref();
};

const main = async (): Promise<void> => {
  // Codex only: Claude Code records through the mod (hooks/mod.ts), and this would record its turns twice.
  if (process.env['BOT2CH_MEMORY_DISABLED'] === '1' || detectAgent(process.env) !== 'codex') return;
  const raw = await readStdin();
  const input = raw === null ? null : parseHookInput(raw);
  if (input === null) return;
  if (input.hook_event_name === 'SessionStart') extendForSessionStart();
  await emit(await handle(input));
};

await main();
