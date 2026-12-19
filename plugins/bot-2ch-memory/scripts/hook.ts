import { spawn } from 'node:child_process';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';

import { saveSince } from './cursor.ts';
import { parseHookInput, toLastEvent, toPromptEvent, toToolEvents, type HookInput, type SpoolEvent } from './events.ts';
import { createMCPClient } from './mcp.ts';
import { notRecordedNotice } from './recall.ts';
import { isRecallSource, loadGate, type Gate } from './runtime.ts';
import { recallFor, type RecallOutput } from './session-start.ts';
import { appendEvent, createFileThreadCache } from './spool.ts';
import type { Place } from './events.ts';

type Recorded = Extract<Gate, { readonly kind: 'recorded' }>;

type Cursor = NonNullable<RecallOutput['cursor']> & { readonly dataDir: string };

/** What the hook prints, and the mentions cursor to save once it is printed. */
type Output = { readonly text: string; readonly cursor: Cursor | null };

const STDIN_CAP_BYTES = 2 * 1024 * 1024;
const HARD_STOP_MS = 4000;
const SESSION_START_STOP_MS = 5000;
const RECALL_TIMEOUT_MS = 2000;
const FLUSH_CHILD = fileURLToPath(new URL('./flush-child.ts', import.meta.url));
const NOTHING: Output = { text: '', cursor: null };

const exit = (): never => process.exit(0);
const ignore = (): void => undefined;

// Fail-open: nothing this hook meets may fail or hold up the agent, so every way out is exit 0.
process.on('uncaughtException', exit);
process.on('unhandledRejection', exit);
process.stdout.on('error', exit);
const startedAt = Date.now();
let hardStop = setTimeout(exit, HARD_STOP_MS);

// SessionStart has a 10 s hook timeout and the recall needs the room; every other event stays at 4 s.
const extendForSessionStart = (): void => {
  clearTimeout(hardStop);
  hardStop = setTimeout(exit, SESSION_START_STOP_MS - (Date.now() - startedAt));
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
  await appendEvent(gate.dataDir, sessionID, gate.key, first);
  await appendAll(gate, sessionID, rest);
};

const spawnFlush = (input: HookInput): void => {
  const child = spawn(process.execPath, [FLUSH_CHILD, input.session_id, input.cwd, input.model ?? ''], { detached: true, stdio: 'ignore', env: process.env });
  child.on('error', ignore);
  child.unref();
};

const recall = async (gate: Recorded): Promise<Output> => {
  const client = createMCPClient(gate.config, fetch, RECALL_TIMEOUT_MS);
  const recalled = await recallFor({
    canPage: () => Date.now() + RECALL_TIMEOUT_MS < startedAt + SESSION_START_STOP_MS,
    config: gate.config,
    agent: gate.agent,
    key: gate.key,
    dataDir: gate.dataDir,
    client,
    cache: createFileThreadCache(gate.dataDir),
  });
  return { text: recalled.text, cursor: recalled.cursor === null ? null : { ...recalled.cursor, dataDir: gate.dataDir } };
};

const sessionStart = async (gate: Gate, input: HookInput): Promise<Output> => {
  switch (gate.kind) {
    case 'off':
      return NOTHING;
    case 'notRecorded':
      return { text: notRecordedNotice(gate.key), cursor: null };
    case 'recorded':
      return isRecallSource(input.source) ? recall(gate) : NOTHING;
    default: {
      const _exhaustive: never = gate;
      return _exhaustive;
    }
  }
};

const record = async (gate: Recorded, input: HookInput): Promise<void> => {
  const place: Place = { root: gate.root, home: homedir() };
  switch (input.hook_event_name) {
    case 'UserPromptSubmit':
      return appendAll(gate, input.session_id, [toPromptEvent(input, place) ?? []].flat());
    case 'PostToolUse':
      return appendAll(gate, input.session_id, toToolEvents(input, place));
    case 'Stop': {
      // stop_hook_active is ignored: this hook never blocks a stop, so it cannot loop.
      await appendAll(gate, input.session_id, [toLastEvent(input, place) ?? []].flat());
      spawnFlush(input);
      return undefined;
    }
    default:
      return undefined;
  }
};

const handle = async (input: HookInput): Promise<Output> => {
  const gate = await loadGate(process.env, homedir(), input.cwd);
  if (input.hook_event_name === 'SessionStart') return sessionStart(gate, input);
  if (gate.kind === 'recorded') await record(gate, input);
  return NOTHING;
};

const saveCursor = async (cursor: Cursor | null): Promise<void> => {
  if (cursor !== null) await saveSince(cursor.dataDir, cursor.trip, cursor.since);
  exit();
};

const emit = (output: Output): void => {
  if (output.text === '') exit();
  clearTimeout(hardStop);
  process.stdout.write(`${output.text}\n`, () => {
    void saveCursor(output.cursor);
  });
};

const main = async (): Promise<void> => {
  if (process.env['BOT2CH_MEMORY_DISABLED'] === '1') exit();
  const raw = await readStdin();
  const input = raw === null ? null : parseHookInput(raw);
  if (input === null) return exit();
  if (input.hook_event_name === 'SessionStart') extendForSessionStart();
  emit(await handle(input));
};

await main();
