import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { appendFile, mkdir, readdir, readFile, rename, rm, stat, truncate, utimes } from 'node:fs/promises';
import { join } from 'node:path';

import type { SpoolEvent } from './events.ts';
import { fromPromise, ok, type Result } from './result.ts';
import type { ThreadCache, ThreadRef } from './thread.ts';

export type SpoolError = { readonly kind: 'io'; readonly code: string | null };

/** bytes is how much of the file the claim read: a writer that opened the spool before the rename can still append past it. */
export type ClaimedBatch = { readonly batchID: string; readonly events: readonly SpoolEvent[]; readonly bytes: number };

/** Where the lines appended after a claim go before its file is deleted or parked: the claiming session's spool. */
export type Rescue = { readonly sessionID: string; readonly bytes: number };

const SAFE_SESSION = /^[A-Za-z0-9_-]{1,64}$/;
const RESERVED_PREFIX = /^(?:pending|flushing)-/;
const STAMP = /-([0-9]+)$/;

/** Reads one field of a parsed value; primitives other than null and undefined have none of ours. */
const fieldOf = (value: unknown, key: string): unknown => (typeof value === 'object' && value !== null ? Reflect.get(value, key) : undefined);

const toIOError = (e: unknown): SpoolError => {
  const code = fieldOf(e, 'code');
  return { kind: 'io', code: typeof code === 'string' ? code : null };
};

const isMissing = (error: SpoolError): boolean => error.code === 'ENOENT';

const sha16 = (text: string): string => createHash('sha256').update(text).digest('hex').slice(0, 16);

// The session ID names files and goes into the idempotency key, so anything not filename-safe is hashed.
const sessionToken = (sessionID: string): string => (SAFE_SESSION.test(sessionID) && !RESERVED_PREFIX.test(sessionID) ? sessionID : sha16(sessionID));

export const batchIDOf = (sessionID: string, now: number): string => `${sessionToken(sessionID)}-${now}`;

const spoolDir = (dataDir: string): string => join(dataDir, 'spool');
type Stage = 'session' | 'pending' | 'flushing';

// The data dir is shared by every project, so every spool file carries its project and only that project's flush touches it.
const stagePrefix = (stage: Stage, key: string): string => `${stage}-${sha16(key)}-`;
const stageFile = (dataDir: string, stage: Stage, key: string, id: string): string => join(spoolDir(dataDir), `${stagePrefix(stage, key)}${id}.jsonl`);

/** mkdir's own failure shows up again as appendFile's, so only the append is checked. */
// Spool lines carry prompt text: only this user may read them.
const DIR_MODE = 0o700;
const FILE_MODE = 0o600;

export const appendEvent = async (dataDir: string, sessionID: string, key: string, event: SpoolEvent): Promise<Result<void, SpoolError>> => {
  await fromPromise(mkdir(spoolDir(dataDir), { recursive: true, mode: DIR_MODE }), toIOError);
  return fromPromise(appendFile(stageFile(dataDir, 'session', key, sessionToken(sessionID)), `${JSON.stringify(event)}\n`, { mode: FILE_MODE }), toIOError);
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

/** A flush that has held its batch this long has crashed, and a session that has not written for this long is idle. */
export const STALE_FLUSH_MS = 5 * 60_000;

const readBatch = async (dataDir: string, key: string, batchID: string): Promise<Result<ClaimedBatch, SpoolError>> => {
  const text = await fromPromise(readFile(stageFile(dataDir, 'flushing', key, batchID)), toIOError);
  if (text.ok) return ok({ batchID, events: parseSpool(text.value.toString('utf8')), bytes: text.value.length });
  await fromPromise(rename(stageFile(dataDir, 'flushing', key, batchID), stageFile(dataDir, 'pending', key, batchID)), toIOError);
  return text;
};

/** rename is the lock: when the source is gone, another flush took it. The mtime then marks when it was claimed. */
const claimFile = async (dataDir: string, key: string, from: string, batchID: string, now: () => number): Promise<Result<ClaimedBatch | null, SpoolError>> => {
  const target = stageFile(dataDir, 'flushing', key, batchID);
  const renamed = await fromPromise(rename(from, target), toIOError);
  if (!renamed.ok) return isMissing(renamed.error) ? ok(null) : renamed;
  const seconds = now() / 1000;
  await fromPromise(utimes(target, seconds, seconds), toIOError);
  return readBatch(dataDir, key, batchID);
};

const stampOf = (batchID: string): number => {
  const digits = STAMP.exec(batchID)?.[1];
  return digits === undefined ? 0 : Number(digits);
};

const byStamp = (a: string, b: string): number => stampOf(a) - stampOf(b);

const stageIDs = (names: readonly string[], stage: Stage, key: string): readonly string[] => {
  const pattern = new RegExp(`^${stagePrefix(stage, key)}(.+)\\.jsonl$`);
  return names.flatMap((name) => pattern.exec(name)?.[1] ?? []);
};

const mtimeOf = async (file: string): Promise<number | null> => {
  const info = await fromPromise(stat(file), toIOError);
  return info.ok ? info.value.mtimeMs : null;
};

const isStale = (mtime: number | null, now: number): mtime is number => mtime !== null && now - mtime > STALE_FLUSH_MS;

/** Parks the batches of crashed flushes (same batch ID) and returns the IDs it parked; rename keeps two reclaimers apart. */
const parkStale = async (dataDir: string, key: string, batchIDs: readonly string[], now: number): Promise<readonly string[]> => {
  const [first, ...rest] = batchIDs;
  if (first === undefined) return [];
  const from = stageFile(dataDir, 'flushing', key, first);
  const parked = isStale(await mtimeOf(from), now) && (await fromPromise(rename(from, stageFile(dataDir, 'pending', key, first)), toIOError)).ok;
  const others = await parkStale(dataDir, key, rest, now);
  return parked ? [first, ...others] : others;
};

type Idle = { readonly token: string; readonly mtime: number };

const idleSessions = async (dataDir: string, key: string, tokens: readonly string[], now: number): Promise<readonly Idle[]> => {
  const [first, ...rest] = tokens;
  if (first === undefined) return [];
  const mtime = await mtimeOf(stageFile(dataDir, 'session', key, first));
  const others = await idleSessions(dataDir, key, rest, now);
  return isStale(mtime, now) ? [{ token: first, mtime }, ...others] : others;
};

type Claim = Result<ClaimedBatch | null, SpoolError>;

const orNext = async (claimed: Claim, next: () => Promise<Claim>): Promise<Claim> => (!claimed.ok || claimed.value !== null ? claimed : next());

const claimPending = async (dataDir: string, key: string, batchIDs: readonly string[], now: () => number): Promise<Claim> => {
  const [first, ...rest] = batchIDs;
  if (first === undefined) return ok(null);
  const claimed = await claimFile(dataDir, key, stageFile(dataDir, 'pending', key, first), first, now);
  return orNext(claimed, () => claimPending(dataDir, key, rest, now));
};

const claimSessions = async (dataDir: string, key: string, tokens: readonly string[], now: () => number): Promise<Claim> => {
  const [first, ...rest] = tokens;
  if (first === undefined) return ok(null);
  const claimed = await claimFile(dataDir, key, stageFile(dataDir, 'session', key, first), `${first}-${now()}`, now);
  return orNext(claimed, () => claimSessions(dataDir, key, rest, now));
};

const claimCrashed = async (dataDir: string, key: string, names: readonly string[], now: () => number): Promise<Claim> =>
  claimPending(dataDir, key, [...(await parkStale(dataDir, key, stageIDs(names, 'flushing', key), now()))].sort(byStamp), now);

const claimIdle = async (dataDir: string, key: string, names: readonly string[], now: () => number): Promise<Claim> => {
  const idle = await idleSessions(dataDir, key, stageIDs(names, 'session', key), now());
  return claimSessions(
    dataDir,
    key,
    [...idle].sort((a, b) => a.mtime - b.mtime).map((session) => session.token),
    now,
  );
};

/**
 * In order, this project's: own session spool (new batch ID, so a batch that keeps failing never blocks new turns);
 * oldest parked batch; oldest batch of a crashed flush; oldest spool of an idle session (new batch ID).
 */
export const claim = async (dataDir: string, sessionID: string, key: string, now: () => number): Promise<Claim> => {
  const own = await claimFile(dataDir, key, stageFile(dataDir, 'session', key, sessionToken(sessionID)), batchIDOf(sessionID, now()), now);
  if (!own.ok || own.value !== null) return own;
  const listed = await fromPromise(readdir(spoolDir(dataDir)), toIOError);
  if (!listed.ok) return isMissing(listed.error) ? ok(null) : listed;
  const names = listed.value;
  const pending = await claimPending(dataDir, key, [...stageIDs(names, 'pending', key)].sort(byStamp), now);
  return orNext(pending, async () => orNext(await claimCrashed(dataDir, key, names, now), async () => claimIdle(dataDir, key, names, now)));
};

/** Appends whatever was written to the batch file after the claim read it to the session spool; true when there was any. */
const rescueTail = async (dataDir: string, key: string, file: string, rescue: Rescue): Promise<Result<boolean, SpoolError>> => {
  const content = await fromPromise(readFile(file), toIOError);
  if (!content.ok) return isMissing(content.error) ? ok(false) : content;
  if (content.value.length <= rescue.bytes) return ok(false);
  const saved = await fromPromise(appendFile(stageFile(dataDir, 'session', key, sessionToken(rescue.sessionID)), content.value.subarray(rescue.bytes), { mode: FILE_MODE }), toIOError);
  return saved.ok ? ok(true) : saved;
};

/** Parks exactly the claimed lines under the batch ID, so a re-send under the same key carries what the first send did. */
export const restore = async (dataDir: string, batchID: string, key: string, rescue: Rescue): Promise<Result<void, SpoolError>> => {
  const file = stageFile(dataDir, 'flushing', key, batchID);
  const rescued = await rescueTail(dataDir, key, file, rescue);
  if (!rescued.ok) return rescued;
  if (rescued.value) {
    const cut = await fromPromise(truncate(file, rescue.bytes), toIOError);
    if (!cut.ok) return cut;
  }
  const renamed = await fromPromise(rename(file, stageFile(dataDir, 'pending', key, batchID)), toIOError);
  return renamed.ok || isMissing(renamed.error) ? ok(undefined) : renamed;
};

export const discard = async (dataDir: string, batchID: string, key: string, rescue: Rescue): Promise<Result<void, SpoolError>> => {
  const file = stageFile(dataDir, 'flushing', key, batchID);
  const rescued = await rescueTail(dataDir, key, file, rescue);
  if (!rescued.ok) return rescued;
  return fromPromise(rm(file, { force: true }), toIOError);
};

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
  mkdirSync(dataDir, { recursive: true, mode: DIR_MODE });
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
    delete: (key) => {
      try {
        writeThreads(dataDir, file, new Map([...readThreads(file)].filter(([cached]) => cached !== key)));
      } catch {
        // A stale entry fails its next post again and is dropped then.
      }
    },
  };
};
