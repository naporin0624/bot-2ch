import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { appendFile, mkdir, readdir, readFile, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';

import type { SpoolEvent } from './events.ts';
import { fromPromise, ok, type Result } from './result.ts';
import type { ThreadCache, ThreadRef } from './thread.ts';

export type SpoolError = { readonly kind: 'io'; readonly code: string | null };

export type ClaimedBatch = { readonly batchID: string; readonly events: readonly SpoolEvent[] };

const SAFE_SESSION = /^[A-Za-z0-9_-]{1,64}$/;
const RESERVED_PREFIX = /^(?:pending|flushing)-/;
const PENDING_FILE = /^pending-(.+)\.jsonl$/;
const STAMP = /-([0-9]+)$/;

/** Reads one field of a parsed value; primitives other than null and undefined have none of ours. */
const fieldOf = (value: unknown, key: string): unknown => (typeof value === 'object' && value !== null ? Reflect.get(value, key) : undefined);

const toIOError = (e: unknown): SpoolError => {
  const code = fieldOf(e, 'code');
  return { kind: 'io', code: typeof code === 'string' ? code : null };
};

const isMissing = (error: SpoolError): boolean => error.code === 'ENOENT';

// The session ID names files and goes into the idempotency key, so anything not filename-safe is hashed.
const sessionToken = (sessionID: string): string => (SAFE_SESSION.test(sessionID) && !RESERVED_PREFIX.test(sessionID) ? sessionID : createHash('sha256').update(sessionID).digest('hex').slice(0, 16));

export const batchIDOf = (sessionID: string, now: number): string => `${sessionToken(sessionID)}-${now}`;

const spoolDir = (dataDir: string): string => join(dataDir, 'spool');
const sessionFile = (dataDir: string, sessionID: string): string => join(spoolDir(dataDir), `${sessionToken(sessionID)}.jsonl`);
const flushingFile = (dataDir: string, batchID: string): string => join(spoolDir(dataDir), `flushing-${batchID}.jsonl`);
const pendingFile = (dataDir: string, batchID: string): string => join(spoolDir(dataDir), `pending-${batchID}.jsonl`);

/** mkdir's own failure shows up again as appendFile's, so only the append is checked. */
export const appendEvent = async (dataDir: string, sessionID: string, event: SpoolEvent): Promise<Result<void, SpoolError>> => {
  await fromPromise(mkdir(spoolDir(dataDir), { recursive: true }), toIOError);
  return fromPromise(appendFile(sessionFile(dataDir, sessionID), `${JSON.stringify(event)}\n`), toIOError);
};

type Build = (value: unknown) => SpoolEvent | null;

const withString =
  (key: string, build: (text: string) => SpoolEvent): Build =>
  (value) => {
    const field = fieldOf(value, key);
    return typeof field === 'string' ? build(field) : null;
  };

const BUILDERS: Readonly<Record<SpoolEvent['kind'], Build>> = {
  prompt: withString('text', (text) => ({ kind: 'prompt', text })),
  last: withString('text', (text) => ({ kind: 'last', text })),
  edit: withString('path', (path) => ({ kind: 'edit', path })),
  command: withString('command', (command) => ({ kind: 'command', command })),
  tool: withString('name', (name) => ({ kind: 'tool', name })),
};

const KINDS: ReadonlySet<unknown> = new Set(Object.keys(BUILDERS));

const isKind = (kind: unknown): kind is SpoolEvent['kind'] => KINDS.has(kind);

const toEvent = (value: unknown): SpoolEvent | null => {
  const kind = fieldOf(value, 'kind');
  return isKind(kind) ? BUILDERS[kind](value) : null;
};

const parseLine = (line: string): readonly SpoolEvent[] => {
  try {
    const event = toEvent(JSON.parse(line));
    return event === null ? [] : [event];
  } catch {
    return [];
  }
};

const parseSpool = (text: string): readonly SpoolEvent[] => text.split('\n').flatMap(parseLine);

const readBatch = async (dataDir: string, batchID: string): Promise<Result<ClaimedBatch, SpoolError>> => {
  const text = await fromPromise(readFile(flushingFile(dataDir, batchID), 'utf8'), toIOError);
  if (text.ok) return ok({ batchID, events: parseSpool(text.value) });
  await fromPromise(rename(flushingFile(dataDir, batchID), pendingFile(dataDir, batchID)), toIOError);
  return text;
};

/** rename is the lock: when the source is gone, another flush took it. */
const claimFile = async (dataDir: string, from: string, batchID: string): Promise<Result<ClaimedBatch | null, SpoolError>> => {
  const renamed = await fromPromise(rename(from, flushingFile(dataDir, batchID)), toIOError);
  if (!renamed.ok) return isMissing(renamed.error) ? ok(null) : renamed;
  return readBatch(dataDir, batchID);
};

const stampOf = (batchID: string): number => {
  const digits = STAMP.exec(batchID)?.[1];
  return digits === undefined ? 0 : Number(digits);
};

const pendingIDs = (names: readonly string[]): readonly string[] => names.flatMap((name) => PENDING_FILE.exec(name)?.[1] ?? []).sort((a, b) => stampOf(a) - stampOf(b));

const claimPending = async (dataDir: string, batchIDs: readonly string[]): Promise<Result<ClaimedBatch | null, SpoolError>> => {
  const [first, ...rest] = batchIDs;
  if (first === undefined) return ok(null);
  const claimed = await claimFile(dataDir, pendingFile(dataDir, first), first);
  return !claimed.ok || claimed.value !== null ? claimed : claimPending(dataDir, rest);
};

/** Takes the oldest restored batch (any session) first, then this session's spool under a new batch ID. */
export const claim = async (dataDir: string, sessionID: string, now: () => number): Promise<Result<ClaimedBatch | null, SpoolError>> => {
  const names = await fromPromise(readdir(spoolDir(dataDir)), toIOError);
  if (!names.ok) return isMissing(names.error) ? ok(null) : names;
  const restored = await claimPending(dataDir, pendingIDs(names.value));
  if (!restored.ok || restored.value !== null) return restored;
  return claimFile(dataDir, sessionFile(dataDir, sessionID), batchIDOf(sessionID, now()));
};

export const restore = async (dataDir: string, batchID: string): Promise<Result<void, SpoolError>> => {
  const renamed = await fromPromise(rename(flushingFile(dataDir, batchID), pendingFile(dataDir, batchID)), toIOError);
  return renamed.ok || isMissing(renamed.error) ? ok(undefined) : renamed;
};

export const discard = async (dataDir: string, batchID: string): Promise<Result<void, SpoolError>> => fromPromise(rm(flushingFile(dataDir, batchID), { force: true }), toIOError);

const toEntry = ([key, value]: [string, unknown]): [string, ThreadRef][] => {
  const threadID = fieldOf(value, 'threadID');
  const part = fieldOf(value, 'part');
  return typeof threadID === 'string' && Number.isInteger(part) && Number(part) >= 1 ? [[key, { threadID, part: Number(part) }]] : [];
};

const readThreads = (file: string): ReadonlyMap<string, ThreadRef> => {
  try {
    const parsed: unknown = JSON.parse(readFileSync(file, 'utf8'));
    return new Map(Object.entries(Object(parsed)).flatMap(toEntry));
  } catch {
    return new Map();
  }
};

const writeThreads = (dataDir: string, file: string, threads: ReadonlyMap<string, ThreadRef>): void => {
  const temp = `${file}.${randomUUID()}.tmp`;
  mkdirSync(dataDir, { recursive: true });
  writeFileSync(temp, JSON.stringify(Object.fromEntries(threads)));
  renameSync(temp, file);
};

/** threads.json maps a project key to its memory thread; it is only a cache, so a failed write is dropped. */
export const createFileThreadCache = (dataDir: string): ThreadCache => {
  const file = join(dataDir, 'threads.json');
  return {
    get: (key) => readThreads(file).get(key) ?? null,
    set: (key, ref) => {
      try {
        writeThreads(dataDir, file, new Map([...readThreads(file), [key, ref]]));
      } catch {
        // A lost cache entry is found again with list_threads.
      }
    },
  };
};
