import type { Agent } from './config.ts';
import { joinPath } from './path.ts';
import type { PlatformFS } from './platform.ts';
import { err, fromPromise, ok, type Result } from './result.ts';
import { fieldOf, randomToken, sha16, toIOError, type IOError } from './values.ts';

export type IdentityError = IOError;

export type Identity = { readonly secret: string; readonly generated: boolean; readonly trip: string | null };

/** A trip and the fingerprint of the secret and agent it was derived from. */
type SavedTrip = { readonly trip: string; readonly of: string };

/** secret is only ever a generated one: a configured secret stays in the config. */
type Stored = { readonly secret: string | null; readonly trips: Readonly<Partial<Record<Agent, SavedTrip>>> };

const FILE_MODE = 0o600;
const DIR_MODE = 0o700;
const AGENTS: readonly Agent[] = ['claude-code', 'codex'];

/** The board refuses an author whose secret is shorter (MIN_TRIP_SECRET_CHARS in packages/domain), and counts `secret:agent`. */
export const MIN_SECRET_CHARS = 12;

/** Whether the configured secret alone is under the minimum, counted as the board counts. */
export const isShortSecret = (configSecret: string | null): boolean => configSecret !== null && Array.from(configSecret.normalize('NFC')).length < MIN_SECRET_CHARS;

export const authorFor = (name: string, secret: string, agent: Agent): string => `${name}#${secret}:${agent}`;

/** The board derives the trip from `secret:agent`, so a trip is trusted only for the same pair. */
export const fingerprintOf = (secret: string, agent: Agent): string => sha16(`${secret}:${agent}`);

const identityPath = (dataDir: string): string => joinPath(dataDir, 'identity.json');

const nonEmpty = (value: unknown): string | null => (typeof value === 'string' && value !== '' ? value : null);

const EMPTY: Stored = { secret: null, trips: {} };

const toSavedTrip = (value: unknown): SavedTrip | null => {
  const trip = nonEmpty(fieldOf(value, 'trip'));
  const of = nonEmpty(fieldOf(value, 'of'));
  return trip === null || of === null ? null : { trip, of };
};

const toTrips = (value: unknown): Stored['trips'] =>
  Object.fromEntries(
    AGENTS.flatMap((agent) => {
      const saved = toSavedTrip(fieldOf(value, agent));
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

/** A missing file is an empty record; any other read error is not, since writing over the file would lose the secret in it. */
const readStored = async (fs: PlatformFS, dataDir: string): Promise<Result<Stored, IdentityError>> => {
  const file = await fromPromise(fs.read(identityPath(dataDir)), toIOError);
  if (file.ok) return ok(toStored(new TextDecoder().decode(file.value)));
  return file.error.code === 'ENOENT' ? ok(EMPTY) : file;
};

// A new file renamed over the old one: a reader never sees half a file, and the mode is always the private one.
const persist = async (fs: PlatformFS, dataDir: string, body: string): Promise<void> => {
  const temp = joinPath(dataDir, `.identity-${crypto.randomUUID()}.tmp`);
  await fs.mkdir(dataDir, { mode: DIR_MODE });
  await fs.write(temp, body, { mode: FILE_MODE });
  await fs.rename(temp, identityPath(dataDir));
};

const writeStored = (fs: PlatformFS, dataDir: string, stored: Stored): Promise<Result<void, IdentityError>> =>
  fromPromise(
    persist(fs, dataDir, JSON.stringify({ ...(stored.secret === null ? {} : { secret: stored.secret }), ...(Object.keys(stored.trips).length === 0 ? {} : { trips: stored.trips }) })),
    toIOError,
  );

const tripFor = (stored: Stored, secret: string, agent: Agent): string | null => {
  const saved = stored.trips[agent];
  return saved !== undefined && saved.of === fingerprintOf(secret, agent) ? saved.trip : null;
};

export const loadIdentity = async (fs: PlatformFS, dataDir: string, configSecret: string | null, agent: Agent): Promise<Result<Identity, IdentityError>> => {
  const stored = await readStored(fs, dataDir);
  if (!stored.ok) return configSecret === null ? stored : ok({ secret: configSecret, generated: false, trip: null });
  const known = configSecret ?? stored.value.secret;
  if (known !== null) return ok({ secret: known, generated: false, trip: tripFor(stored.value, known, agent) });
  const secret = randomToken(24);
  const saved = await writeStored(fs, dataDir, { ...stored.value, secret });
  return saved.ok ? ok({ secret, generated: true, trip: null }) : err(saved.error);
};

/** Records the trip the board answered for `secret:agent`; the other agent's trip and the generated secret stay. */
export const saveTrip = async (fs: PlatformFS, dataDir: string, secret: string, agent: Agent, trip: string): Promise<Result<void, IdentityError>> => {
  const stored = await readStored(fs, dataDir);
  if (!stored.ok) return stored;
  return writeStored(fs, dataDir, { secret: stored.value.secret, trips: { ...stored.value.trips, [agent]: { trip, of: fingerprintOf(secret, agent) } } });
};
