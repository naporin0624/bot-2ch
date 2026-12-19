import { randomBytes } from 'node:crypto';
import { chmod, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import type { Agent } from './config.ts';
import { err, fromPromise, ok, type Result } from './result.ts';

export type IdentityError = { readonly kind: 'io'; readonly code: string | null };

export type Identity = { readonly secret: string; readonly generated: boolean; readonly trip: string | null };

type Stored = { readonly secret: string | null; readonly trip: string | null };

const FILE_MODE = 0o600;
const DIR_MODE = 0o700;

export const authorFor = (name: string, secret: string, agent: Agent): string => `${name}#${secret}:${agent}`;

const identityPath = (dataDir: string): string => join(dataDir, 'identity.json');

const toIOError = (e: unknown): IdentityError => {
  const code: unknown = Reflect.get(Object(e), 'code');
  return { kind: 'io', code: typeof code === 'string' ? code : null };
};

const nonEmpty = (value: unknown): string | null => (typeof value === 'string' && value !== '' ? value : null);

const EMPTY: Stored = { secret: null, trip: null };

// Object() turns null and primitives into objects without our fields, so any JSON that is not our object reads as empty.
const toStored = (text: string): Stored => {
  try {
    const parsed = Object(JSON.parse(text));
    return { secret: nonEmpty(Reflect.get(parsed, 'secret')), trip: nonEmpty(Reflect.get(parsed, 'trip')) };
  } catch {
    return EMPTY;
  }
};

const readStored = async (dataDir: string): Promise<Stored> => {
  const file = await fromPromise(readFile(identityPath(dataDir)), toIOError);
  return file.ok ? toStored(file.value.toString()) : EMPTY;
};

const persist = async (dataDir: string, body: string): Promise<void> => {
  const path = identityPath(dataDir);
  await mkdir(dataDir, { recursive: true, mode: DIR_MODE });
  await writeFile(path, body, { mode: FILE_MODE });
  // writeFile applies the mode only to a new file; the secret must not stay readable in an older one.
  await chmod(path, FILE_MODE);
};

const writeStored = (dataDir: string, stored: Stored): Promise<Result<void, IdentityError>> =>
  fromPromise(persist(dataDir, JSON.stringify({ ...(stored.secret === null ? {} : { secret: stored.secret }), ...(stored.trip === null ? {} : { trip: stored.trip }) })), toIOError);

// A trip belongs to the secret it was made from: a file that names another secret says nothing about this one.
const tripFor = (stored: Stored, secret: string): string | null => (stored.secret === null || stored.secret === secret ? stored.trip : null);

export const loadIdentity = async (dataDir: string, configSecret: string | null): Promise<Result<Identity, IdentityError>> => {
  const stored = await readStored(dataDir);
  if (configSecret !== null) return ok({ secret: configSecret, generated: false, trip: tripFor(stored, configSecret) });
  if (stored.secret !== null) return ok({ secret: stored.secret, generated: false, trip: stored.trip });
  const secret = randomBytes(24).toString('base64url');
  const saved = await writeStored(dataDir, { secret, trip: null });
  return saved.ok ? ok({ secret, generated: true, trip: null }) : err(saved.error);
};

export const saveTrip = async (dataDir: string, trip: string): Promise<Result<void, IdentityError>> => {
  const stored = await readStored(dataDir);
  return writeStored(dataDir, { secret: stored.secret, trip });
};
