import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import type { Agent } from './config.ts';
import { err, fromPromise, ok, type Result } from './result.ts';

export type IdentityError = { readonly kind: 'io'; readonly code: string | null };

export type Identity = { readonly secret: string; readonly generated: boolean; readonly trip: string | null };

/** A trip and the fingerprint of the secret and agent it was derived from. */
type SavedTrip = { readonly trip: string; readonly of: string };

/** secret is only ever a generated one: a configured secret stays in the config. */
type Stored = { readonly secret: string | null; readonly trips: Readonly<Partial<Record<Agent, SavedTrip>>> };

const FILE_MODE = 0o600;
const DIR_MODE = 0o700;
const AGENTS: readonly Agent[] = ['claude-code', 'codex'];

export const authorFor = (name: string, secret: string, agent: Agent): string => `${name}#${secret}:${agent}`;

/** The board derives the trip from `secret:agent`, so a trip is trusted only for the same pair. */
export const fingerprintOf = (secret: string, agent: Agent): string => createHash('sha256').update(`${secret}:${agent}`).digest('hex').slice(0, 16);

const identityPath = (dataDir: string): string => join(dataDir, 'identity.json');

const toIOError = (e: unknown): IdentityError => {
  const code: unknown = Reflect.get(Object(e), 'code');
  return { kind: 'io', code: typeof code === 'string' ? code : null };
};

const nonEmpty = (value: unknown): string | null => (typeof value === 'string' && value !== '' ? value : null);

const EMPTY: Stored = { secret: null, trips: {} };

const toSavedTrip = (value: unknown): SavedTrip | null => {
  const trip = nonEmpty(Reflect.get(Object(value), 'trip'));
  const of = nonEmpty(Reflect.get(Object(value), 'of'));
  return trip === null || of === null ? null : { trip, of };
};

const toTrips = (value: unknown): Stored['trips'] =>
  Object.fromEntries(
    AGENTS.flatMap((agent) => {
      const saved = toSavedTrip(Reflect.get(Object(value), agent));
      return saved === null ? [] : [[agent, saved]];
    }),
  );

// Object() turns null and primitives into objects without our fields, so any JSON that is not our object reads as empty.
const toStored = (text: string): Stored => {
  try {
    const parsed = Object(JSON.parse(text));
    return { secret: nonEmpty(Reflect.get(parsed, 'secret')), trips: toTrips(Reflect.get(parsed, 'trips')) };
  } catch {
    return EMPTY;
  }
};

const readStored = async (dataDir: string): Promise<Stored> => {
  const file = await fromPromise(readFile(identityPath(dataDir)), toIOError);
  return file.ok ? toStored(file.value.toString()) : EMPTY;
};

// A new file renamed over the old one: a reader never sees half a file, and the mode is always the private one.
const persist = async (dataDir: string, body: string): Promise<void> => {
  const temp = join(dataDir, `.identity-${randomUUID()}.tmp`);
  await mkdir(dataDir, { recursive: true, mode: DIR_MODE });
  await writeFile(temp, body, { mode: FILE_MODE });
  await rename(temp, identityPath(dataDir));
};

const writeStored = (dataDir: string, stored: Stored): Promise<Result<void, IdentityError>> =>
  fromPromise(
    persist(dataDir, JSON.stringify({ ...(stored.secret === null ? {} : { secret: stored.secret }), ...(Object.keys(stored.trips).length === 0 ? {} : { trips: stored.trips }) })),
    toIOError,
  );

const tripFor = (stored: Stored, secret: string, agent: Agent): string | null => {
  const saved = stored.trips[agent];
  return saved !== undefined && saved.of === fingerprintOf(secret, agent) ? saved.trip : null;
};

export const loadIdentity = async (dataDir: string, configSecret: string | null, agent: Agent): Promise<Result<Identity, IdentityError>> => {
  const stored = await readStored(dataDir);
  const known = configSecret ?? stored.secret;
  if (known !== null) return ok({ secret: known, generated: false, trip: tripFor(stored, known, agent) });
  const secret = randomBytes(24).toString('base64url');
  const saved = await writeStored(dataDir, { ...stored, secret });
  return saved.ok ? ok({ secret, generated: true, trip: null }) : err(saved.error);
};

/** Records the trip the board answered for `secret:agent`; the other agent's trip and the generated secret stay. */
export const saveTrip = async (dataDir: string, secret: string, agent: Agent, trip: string): Promise<Result<void, IdentityError>> => {
  const stored = await readStored(dataDir);
  return writeStored(dataDir, { secret: stored.secret, trips: { ...stored.trips, [agent]: { trip, of: fingerprintOf(secret, agent) } } });
};
