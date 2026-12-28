import { readView } from './checkout-git.ts';
import { saveSince } from './cursor.ts';
import type { SpoolEvent } from './events.ts';
import { flushBatches } from './flush-batches.ts';
import { runFlush } from './flush.ts';
import { authorFor, loadIdentity, saveTrip } from './identity.ts';
import { createFlushLog, lastFlushOf, withUnspooled, writeLastFlush, type FlushEnd, type Unspooled } from './last-flush.ts';
import { createMCPClient } from './mcp.ts';
import { checkoutEventsOf, editPathOf, placeOf, promptEventsOf, toolCallEventsOf, turnRecordOf, type ModPrompt, type ModToolCall, type ModTurn } from './mod-events.ts';
import { budgetedClient, createModFlusher, MOD_BATCH_WINDOW_MS, MOD_FLUSH_BUDGET_MS, summaryMSLeft, type FlushRun, type ModFlusher } from './mod-flush.ts';
import { modGate } from './mod-gate.ts';
import { modSummarizer, type ModModelHost } from './mod-summarize.ts';
import { joinPath } from './path.ts';
import { createModPlatform, modDataDir, type ModHost, type ModPlatform } from './platform-mod.ts';
import { PROJECT_CACHE_MS } from './project-cache.ts';
import { gitBudgetOf } from './project.ts';
import { canPageAt, recallTimeoutMS, SESSION_START_STOP_MS } from './recall-budget.ts';
import { recallContext, type ContextBlock } from './recall-context.ts';
import { fromPromise, type Result } from './result.ts';
import { FLUSH_GIT_TIMEOUT_MS, type Gate } from './runtime.ts';
import { recallFor, type RecallOutput } from './session-start.ts';
import { appendEvent, appendMeta, createFileThreadCache, spoolDirOf } from './spool.ts';
import type { IOError } from './values.ts';

type Recorded = Extract<Gate, { readonly kind: 'recorded' }>;

type Options = Readonly<Record<string, unknown>>;

/** The part of a mod's `$` the memory uses, beyond what the platform and the gate read. */
export type ModMemoryHost = ModHost &
  ModModelHost & {
    readonly session: ModHost['session'] & { readonly id: () => Promise<string>; readonly waitUntil: (work: Promise<unknown>) => void };
    readonly clock: { readonly after: (ms: number, fn: () => void) => unknown };
  };

/** What each hook of mod.ts hands on; every one fails open, so a hook always goes on to next(e). */
export type ModMemory = {
  readonly sessionStart: () => Promise<void>;
  readonly promptContext: (blocks: readonly ContextBlock[]) => Promise<readonly ContextBlock[]>;
  readonly promptSubmit: (e: ModPrompt) => Promise<void>;
  readonly toolCall: (e: ModToolCall) => Promise<void>;
  readonly turnComplete: (e: ModTurn) => Promise<void>;
};

type Cached = { readonly gate: Promise<Gate>; readonly at: number; readonly isSettled: () => boolean };

/** The first append since the last record that the spool did not take; the flush takes it into its record. */
type UnspooledNote = { readonly note: (gate: Recorded, appended: Result<void, IOError>) => void; readonly take: () => Unspooled | null };

const createUnspooledNote = (): UnspooledNote => {
  let first: Unspooled | null = null;
  return {
    note: (gate, appended) => {
      if (!appended.ok) first ??= { dir: spoolDirOf(gate.dataDir), error: appended.error };
    },
    take: () => {
      const taken = first;
      first = null;
      return taken;
    },
  };
};

const appendAll = async (platform: ModPlatform, unspooled: UnspooledNote, gate: Recorded, sessionID: string, events: readonly SpoolEvent[]): Promise<void> => {
  const [first, ...rest] = events;
  if (first === undefined) return;
  unspooled.note(gate, await appendEvent(platform.fs, gate.dataDir, sessionID, gate.key, first));
  await appendAll(platform, unspooled, gate, sessionID, rest);
};

const gitEnvOf = (platform: ModPlatform): Readonly<Record<string, string | undefined>> => ({ BOT2CH_MEMORY_GIT_TIMEOUT_MS: platform.env.get('BOT2CH_MEMORY_GIT_TIMEOUT_MS') });

// oxlint-disable-next-line func-style -- validate follows $ past an import only into a function declaration
async function scriptOf(host: ModMemoryHost, name: 'login.ts' | 'approve.ts'): Promise<string> {
  const root = (await host.process.hookEnv())['CLAUDE_PLUGIN_ROOT'];
  return root === undefined || root === '' ? `scripts/${name}` : joinPath(root, 'scripts', name);
}

// The same 8 s the SessionStart hook had, counted from when prompt.context started: a slow board holds the first reply no longer.
// oxlint-disable-next-line func-style -- validate follows $ past an import only into a function declaration
async function recallOf(host: ModMemoryHost, platform: ModPlatform, gate: Recorded, startedAt: number): Promise<RecallOutput> {
  const now = platform.clock.now;
  const io = { run: platform.process.run, now, outside: platform.home };
  const client = createMCPClient(gate.config, { fs: platform.fs, home: platform.home, dataDir: gate.dataDir, fetchFn: platform.http.fetch, timeoutMS: () => recallTimeoutMS(startedAt, now()), now });
  return recallFor({
    fs: platform.fs,
    canPage: () => canPageAt(startedAt, now()),
    viewOf: async (checkouts) => readView(io, gate.root, checkouts, gitBudgetOf(gitEnvOf(platform), startedAt + SESSION_START_STOP_MS - now())),
    config: gate.config,
    agent: gate.agent,
    key: gate.key,
    dataDir: gate.dataDir,
    client,
    cache: createFileThreadCache(platform.fs, gate.dataDir, gate.config.board),
    home: platform.home,
    loginScript: await scriptOf(host, 'login.ts'),
  });
}

// Every call, the summary and the batch window run out by the run's deadline.
// oxlint-disable-next-line func-style -- validate follows $ past an import only into a function declaration
async function flushRecorded(host: ModMemoryHost, platform: ModPlatform, run: FlushRun, gate: Recorded): Promise<FlushEnd> {
  const now = platform.clock.now;
  const msLeft = (): number => run.deadline - now();
  const identity = await loadIdentity(platform.fs, gate.dataDir, gate.config.secret, gate.agent);
  if (!identity.ok) return { kind: 'identityFailed', key: gate.key, error: identity.error };
  const log = createFlushLog();
  const client = createMCPClient(gate.config, { fs: platform.fs, home: platform.home, dataDir: gate.dataDir, fetchFn: platform.http.fetch, timeoutMS: () => Math.max(1, msLeft()), now });
  const deps = {
    fs: platform.fs,
    dataDir: gate.dataDir,
    sessionID: run.sessionID,
    client: log.watch(budgetedClient(client, msLeft)),
    board: gate.config.board,
    author: authorFor(gate.config.name, identity.value.secret, gate.agent),
    key: gate.key,
    cache: createFileThreadCache(platform.fs, gate.dataDir, gate.config.board),
    agent: gate.agent,
    home: platform.home,
    summarizer: gate.config.summarizer,
    summarize: modSummarizer(host, () => summaryMSLeft(msLeft())),
    now,
  };
  await flushBatches({
    flush: log.track(async () => runFlush(deps)),
    saveTrip: async (trip) => saveTrip(platform.fs, gate.dataDir, identity.value.secret, gate.agent, trip),
    now,
    startedAt: run.deadline - MOD_FLUSH_BUDGET_MS,
    windowMS: MOD_BATCH_WINDOW_MS,
  });
  return log.endOf(gate.key);
}

// oxlint-disable-next-line func-style -- validate follows $ past an import only into a function declaration
function createFlusher(host: ModMemoryHost, platform: () => Promise<ModPlatform>, options: Options, unspooled: UnspooledNote): ModFlusher {
  return createModFlusher({
    now: Date.now,
    // Decided again before posting: a cached gate may be stale, and an opt-out must keep the turn off the board.
    // BOT2CH_MEMORY_GIT_TIMEOUT_MS may ask for more than the run has: the run's deadline caps it.
    gate: async (run) => modGate(host, await platform(), options, { gitTimeoutMS: FLUSH_GIT_TIMEOUT_MS, gitCapMS: Math.max(1, run.deadline - Date.now()) }),
    flush: async (run, gate) => withUnspooled(await flushRecorded(host, await platform(), run, gate), unspooled.take()),
    log: async (run, end) => {
      const dataDir = await modDataDir(host);
      if (dataDir !== null) await writeLastFlush((await platform()).fs, dataDir, lastFlushOf(end, new Date(), run.sessionID, 'mod'));
    },
  });
}

// A symlinked path is shown relative to the root as the Node hook shows it; a mod has no synchronous realpath.
// oxlint-disable-next-line func-style -- validate follows $ past an import only into a function declaration
async function realPathsOf(host: ModMemoryHost, e: ModToolCall): Promise<Readonly<Record<string, string>>> {
  const path = editPathOf(e);
  if (path === null) return {};
  const stat = await fromPromise(host.fs.stat(path, { resolve: true }), String);
  return stat.ok && stat.value.realPath !== undefined ? { [path]: stat.value.realPath } : {};
}

// Fail-open: whatever recording meets, the hook goes on.
const quietly = async <T>(work: () => Promise<T>, fallback: T): Promise<T> => {
  const done = await fromPromise(work(), String);
  return done.ok ? done.value : fallback;
};

/** What one module instance keeps between hooks: its platform, the gate per session root, and the flush scheduler. */
type Kept = {
  readonly platform: () => Promise<ModPlatform>;
  readonly gateOf: () => Promise<Gate>;
  /** Drops the answers kept for the turn, so the next event asks again. */
  readonly endTurn: () => void;
  readonly unspooled: UnspooledNote;
  readonly flusher: ModFlusher;
};

const recordedOf = async (kept: Kept): Promise<Recorded | null> => {
  const gate = await kept.gateOf();
  return gate.kind === 'recorded' ? gate : null;
};

// oxlint-disable-next-line func-style -- validate follows $ past an import only into a function declaration
async function record(host: ModMemoryHost, kept: Kept, events: (gate: Recorded, platform: ModPlatform) => Promise<readonly SpoolEvent[]>): Promise<void> {
  const gate = await recordedOf(kept);
  if (gate === null) return;
  const ready = await kept.platform();
  await appendAll(ready, kept.unspooled, gate, await host.session.id(), await events(gate, ready));
}

// oxlint-disable-next-line func-style -- validate follows $ past an import only into a function declaration
async function answerContext(host: ModMemoryHost, kept: Kept, blocks: readonly ContextBlock[]): Promise<readonly ContextBlock[]> {
  const ready = await kept.platform();
  const startedAt = ready.clock.now();
  const gate = await kept.gateOf();
  const answer = await recallContext(blocks, gate, async (recorded) => recallOf(host, ready, recorded, startedAt), await scriptOf(host, 'approve.ts'));
  const { cursor } = answer;
  // After the answer, as the hook saved it only once printed: a cut-off answer does not skip mentions.
  if (cursor !== null && gate.kind === 'recorded') host.clock.after(0, () => void saveSince(ready.fs, gate.dataDir, cursor.trip, cursor.since));
  return answer.blocks;
}

// oxlint-disable-next-line func-style -- validate follows $ past an import only into a function declaration
async function completeTurn(host: ModMemoryHost, kept: Kept, e: ModTurn): Promise<void> {
  const ready = await kept.platform();
  const gate = await recordedOf(kept);
  const turn = gate === null ? null : turnRecordOf(e, placeOf(gate.root, ready.home, {}));
  if (gate === null || turn === null) return;
  const sessionID = await host.session.id();
  const checkout = checkoutEventsOf(await host.vcs.detect({ path: gate.root }));
  await appendAll(ready, kept.unspooled, gate, sessionID, [...checkout, ...turn.events]);
  kept.unspooled.note(gate, await appendMeta(ready.fs, gate.dataDir, gate.key, { sessionID, agent: gate.agent, model: turn.model }));
  // Started after the hook returns; a headless run waits for it (and any flush queued behind it) up to 30 s.
  host.session.waitUntil(new Promise<void>((resolve) => host.clock.after(0, () => resolve(kept.flusher.request({ sessionID })))));
}

// One answer per session root serves a turn's hooks (a session start begins one); the flush asks again before posting. PROJECT_CACHE_MS caps a long turn.
// oxlint-disable-next-line func-style -- validate follows $ past an import only into a function declaration
function keep(host: ModMemoryHost, options: Options): Kept {
  let platformOnce: Promise<ModPlatform> | null = null;
  let gates: ReadonlyMap<string, Cached> = new Map();
  const platform = async (): Promise<ModPlatform> => {
    platformOnce ??= createModPlatform(host);
    return platformOnce;
  };
  const gateOf = async (): Promise<Gate> => {
    const root = await host.session.root();
    const cached = gates.get(root);
    if (cached !== undefined && Date.now() - cached.at < PROJECT_CACHE_MS) return cached.gate;
    let settled = false;
    const gate = (async () => {
      try {
        return await modGate(host, await platform(), options);
      } finally {
        settled = true;
      }
    })();
    gates = new Map([...gates, [root, { gate, at: Date.now(), isSettled: () => settled }]]);
    return gate;
  };
  const unspooled = createUnspooledNote();
  // An ask still waiting for git is as fresh as a new one: a session start that comes meanwhile shares it.
  const endTurn = (): void => {
    gates = new Map([...gates].filter(([, cached]) => !cached.isSettled()));
  };
  return { platform, gateOf, endTurn, unspooled, flusher: createFlusher(host, platform, options, unspooled) };
}

/** The memory of one module instance; $ is read at each call through host. */
// oxlint-disable-next-line func-style -- validate follows $ past an import only into a function declaration
export function createModMemory(host: ModMemoryHost, options: Options): ModMemory {
  const kept = keep(host, options);
  return {
    sessionStart: async () =>
      quietly(async () => {
        kept.endTurn();
        await kept.gateOf();
      }, undefined),
    promptContext: async (blocks) => quietly(async () => answerContext(host, kept, blocks), blocks),
    promptSubmit: async (e) => quietly(async () => record(host, kept, async (gate, ready) => promptEventsOf(e, placeOf(gate.root, ready.home, {}))), undefined),
    toolCall: async (e) => quietly(async () => record(host, kept, async (gate, ready) => toolCallEventsOf(e, placeOf(gate.root, ready.home, await realPathsOf(host, e)))), undefined),
    turnComplete: async (e) => {
      await quietly(async () => completeTurn(host, kept, e), undefined);
      // A subagent's turn ends inside the main turn, which goes on with the same answer.
      if (e.agentId === undefined) kept.endTurn();
    },
  };
}
