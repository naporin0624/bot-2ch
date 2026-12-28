import type { FlushOutcome } from './flush.ts';
import type { MCPClient, ToolError } from './mcp.ts';
import { joinPath } from './path.ts';
import type { PlatformFS } from './platform.ts';
import { redact } from './redact.ts';
import { fromPromise, fromThrowable, type Result } from './result.ts';
import type { Gate } from './runtime.ts';
import { fieldOf, isRecord, toIOError, type IOError } from './values.ts';

export type LastFlushOutcome =
  | 'posted'
  | 'empty'
  | 'failed'
  | 'refused'
  | 'not-recorded'
  | 'not-approved'
  | 'gate-off'
  | 'git-failed'
  | 'insecure-dir'
  | 'identity-failed'
  | 'bad-args'
  | 'unauthorized';

/** Who wrote a record: Codex's flush child, or Claude Code's mod. */
export type LastFlushWriter = 'flush-child' | 'mod';

/** One line in <dataDir>/last-flush.json; a reader keeps an outcome or a writer it does not know. */
export type LastFlush = {
  readonly v: 1;
  readonly at: string;
  readonly writer: string;
  readonly outcome: string;
  readonly reason: string;
  readonly key?: string;
  readonly session?: string;
  readonly posted?: number;
};

/** An append the mod could not spool since the last record: the directory it went to and why. */
export type Unspooled = { readonly dir: string; readonly error: IOError };

/** How a flush child run ended, before it is written down. */
export type FlushEnd =
  | { readonly kind: 'badArgs' }
  | { readonly kind: 'unspooled'; readonly key: string; readonly posted: number; readonly unspooled: Unspooled }
  | { readonly kind: 'gateClosed'; readonly gate: Exclude<Gate, { readonly kind: 'recorded' }> }
  | { readonly kind: 'identityFailed'; readonly key: string; readonly error: IOError }
  | { readonly kind: 'flushed'; readonly key: string; readonly outcomes: readonly FlushOutcome[]; readonly lastError: ToolError | null }
  | { readonly kind: 'stopped'; readonly reason: string };

type Summary = { readonly outcome: LastFlushOutcome; readonly reason: string; readonly key?: string; readonly posted?: number };

/** Records how the flush child gave up or what it posted, so a person or the next session can tell why. */
export type FlushLog = {
  readonly watch: (client: MCPClient) => MCPClient;
  readonly track: (flush: () => Promise<FlushOutcome>) => () => Promise<FlushOutcome>;
  readonly endOf: (key: string) => FlushEnd;
};

const REASON_MAX = 200;
const SESSION_LENGTH = 8;
const RETRY = 'the batch waits for the next Stop';
const NOT_PRIVATE = "is not known to be the owner's alone (chmod 700 failed)";
const UNSPOOLED = 'a turn was not spooled';
export const LAST_FLUSH_DIR_MODE = 0o700;
export const LAST_FLUSH_FILE_MODE = 0o600;

export const lastFlushFileOf = (dataDir: string): string => joinPath(dataDir, 'last-flush.json');

/** At most 200 characters on one line, with anything that looks like a secret redacted. */
export const reasonOf = (text: string): string => redact(text).replace(/\s+/g, ' ').trim().slice(0, REASON_MAX);

// Only the kind and its status, code or reason: a message or a body could carry the post or a token.
export const errorOf = (error: ToolError | null): string => {
  if (error === null) return 'unknown';
  switch (error.kind) {
    case 'http':
      return `http ${error.status}`;
    case 'tool':
      return `tool ${error.code}`;
    case 'unauthorized':
      // No credential reaches a board straight behind Access: what is missing is the Portal login.
      return error.reason === 'accessBlocked' ? 'notLoggedIn' : error.reason;
    case 'network':
    case 'protocol':
      return error.kind;
    default: {
      const _exhaustive: never = error;
      return _exhaustive;
    }
  }
};

const closedGateOf = (gate: Extract<FlushEnd, { readonly kind: 'gateClosed' }>['gate']): Summary => {
  switch (gate.kind) {
    case 'off':
      return { outcome: 'gate-off', reason: 'memory is off: no board URL, or BOT2CH_MEMORY_DISABLED=1' };
    case 'notRecorded':
      return { outcome: 'not-recorded', reason: 'the project is not opted in', key: gate.key };
    case 'unapproved':
      return { outcome: 'not-approved', reason: 'the project is opted in, but nobody approved it (approve.ts)', key: gate.key };
    case 'unknown':
      return { outcome: 'git-failed', reason: reasonOf(`git: ${gate.reason}; ${RETRY}`) };
    case 'insecureDir':
      return { outcome: 'insecure-dir', reason: reasonOf(`${gate.dir} ${NOT_PRIVATE}: nothing is recorded`) };
    default: {
      const _exhaustive: never = gate;
      return _exhaustive;
    }
  }
};

const asideNote = (count: number): string => (count === 0 ? '' : `; ${count} refused record(s) set aside, each tried again after a day`);

type Flushed = Extract<FlushEnd, { readonly kind: 'flushed' }>;

const failedOf = (reason: string | undefined, lastError: ToolError | null): Summary =>
  lastError?.kind === 'unauthorized' ? { outcome: 'unauthorized', reason: errorOf(lastError) } : { outcome: 'failed', reason: reasonOf(`${reason ?? errorOf(lastError)}; ${RETRY}`) };

// A run that did not reach the end of the queue knows only the records it set aside itself.
const wentWellOf = (outcomes: readonly FlushOutcome[], posted: number): Summary => {
  const refused = outcomes.filter((outcome) => outcome.kind === 'refused');
  const last = outcomes.at(-1);
  const note = asideNote(last?.kind === 'nothing' ? (last.aside ?? 0) : refused.length);
  const [first] = refused;
  if (first !== undefined) return { outcome: 'refused', reason: `${first.reason}${note}` };
  return posted > 0 ? { outcome: 'posted', reason: `${posted} batch(es) posted${note}` } : { outcome: 'empty', reason: `nothing to post${note}` };
};

// A run that posted and then failed is a failure: its last batch still waits.
const flushedOf = ({ key, outcomes, lastError }: Flushed): Summary => {
  const posted = outcomes.filter((outcome) => outcome.kind === 'posted').length;
  const last = outcomes.at(-1);
  return { ...(last?.kind === 'failed' ? failedOf(last.reason, lastError) : wentWellOf(outcomes, posted)), key, posted };
};

const unspooledOf = ({ key, posted, unspooled }: Extract<FlushEnd, { readonly kind: 'unspooled' }>): Summary =>
  unspooled.error.code === 'EINSECURE'
    ? { outcome: 'insecure-dir', reason: reasonOf(`${unspooled.dir} ${NOT_PRIVATE}: ${UNSPOOLED}`), key, posted }
    : { outcome: 'failed', reason: `spool: io ${unspooled.error.code ?? 'unknown'}; ${UNSPOOLED}`, key, posted };

export const flushOutcomeOf = (end: FlushEnd): Summary => {
  switch (end.kind) {
    case 'badArgs':
      return { outcome: 'bad-args', reason: 'missing session id or cwd' };
    case 'unspooled':
      return unspooledOf(end);
    case 'gateClosed':
      return closedGateOf(end.gate);
    case 'identityFailed':
      return { outcome: 'identity-failed', reason: `identity: io ${end.error.code ?? 'unknown'}`, key: end.key };
    case 'flushed':
      return flushedOf(end);
    case 'stopped':
      return { outcome: 'failed', reason: reasonOf(`${end.reason}; ${RETRY}`) };
    default: {
      const _exhaustive: never = end;
      return _exhaustive;
    }
  }
};

/** A flush that went well names an append that was not spooled instead: an empty record would hide why the turn is missing. */
export const withUnspooled = (end: FlushEnd, unspooled: Unspooled | null): FlushEnd => {
  if (unspooled === null || end.kind !== 'flushed') return end;
  const { outcome, posted = 0 } = flushedOf(end);
  return outcome === 'posted' || outcome === 'empty' || outcome === 'refused' ? { kind: 'unspooled', key: end.key, posted, unspooled } : end;
};

export const lastFlushOf = (end: FlushEnd, at: Date, sessionID: string | undefined, writer: LastFlushWriter): LastFlush => {
  const { outcome, reason, key, posted } = flushOutcomeOf(end);
  return {
    v: 1,
    at: at.toISOString(),
    writer,
    outcome,
    reason,
    ...(key === undefined ? {} : { key }),
    ...(sessionID === undefined || sessionID === '' ? {} : { session: sessionID.slice(0, SESSION_LENGTH) }),
    ...(posted === undefined ? {} : { posted }),
  };
};

export const serializeLastFlush = (record: LastFlush): string => `${JSON.stringify(record)}\n`;

const stringField = (value: unknown, name: string): Readonly<Record<string, string>> => {
  const field = fieldOf(value, name);
  return typeof field === 'string' ? { [name]: field } : {};
};

const countField = (value: unknown): { readonly posted?: number } => {
  const posted = fieldOf(value, 'posted');
  return Number.isSafeInteger(posted) && Number(posted) >= 0 ? { posted: Number(posted) } : {};
};

/** The record a writer left, or null when it is not a v1 record; an optional field of the wrong type is dropped. */
export const readLastFlush = (text: string): LastFlush | null => {
  const parsed = fromThrowable(() => JSON.parse(text) as unknown, String);
  if (!parsed.ok || !isRecord(parsed.value)) return null;
  const { v, at, writer, outcome, reason } = parsed.value;
  if (v !== 1 || typeof at !== 'string' || typeof writer !== 'string' || typeof outcome !== 'string' || typeof reason !== 'string') return null;
  return { v, at, writer, outcome, reason, ...stringField(parsed.value, 'key'), ...stringField(parsed.value, 'session'), ...countField(parsed.value) };
};

// Renamed over the run before, so a reader never sees half a record.
const persist = async (fs: PlatformFS, dataDir: string, record: LastFlush): Promise<void> => {
  const file = lastFlushFileOf(dataDir);
  const temp = `${file}.${crypto.randomUUID()}.tmp`;
  await fs.mkdir(dataDir, { mode: LAST_FLUSH_DIR_MODE });
  await fs.write(temp, serializeLastFlush(record), { mode: LAST_FLUSH_FILE_MODE });
  await fs.rename(temp, file);
};

/** Why the child was stopped: the hard stop passes no value, an uncaught error is named by its name only. */
export const stopReasonOf = (thrown: unknown, hardStop: boolean): string => {
  if (hardStop) return 'hard stop';
  return `uncaught: ${thrown instanceof Error ? thrown.name : typeof thrown}`;
};

export const writeLastFlush = (fs: PlatformFS, dataDir: string, record: LastFlush): Promise<Result<void, IOError>> => fromPromise(persist(fs, dataDir, record), toIOError);

export const createFlushLog = (): FlushLog => {
  let outcomes: readonly FlushOutcome[] = [];
  let lastError: ToolError | null = null;
  const watch = (client: MCPClient): MCPClient => ({
    call: async (name, args) => {
      const result = await client.call(name, args);
      lastError = result.ok ? null : result.error;
      return result;
    },
  });
  const track = (flush: () => Promise<FlushOutcome>) => async (): Promise<FlushOutcome> => {
    const outcome = await flush();
    outcomes = [...outcomes, outcome];
    return outcome;
  };
  return { watch, track, endOf: (key) => ({ kind: 'flushed', key, outcomes, lastError }) };
};
