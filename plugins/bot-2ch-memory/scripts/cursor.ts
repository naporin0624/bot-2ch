import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { fromPromise, type Result } from './result.ts';

export type CursorError = { readonly kind: 'io'; readonly message: string };

type Cursors = Readonly<Record<string, string>>;

const DIR_MODE = 0o700;

const cursorFile = (dataDir: string): string => join(dataDir, 'mentions.json');

const toIOError = (e: unknown): CursorError => ({ kind: 'io', message: String(e) });

const toCursors = (text: string): Cursors => {
  try {
    const parsed: unknown = JSON.parse(text);
    return Object.fromEntries(Object.entries(Object(parsed)).filter((entry): entry is [string, string] => typeof entry[1] === 'string'));
  } catch {
    return {};
  }
};

const readCursors = async (dataDir: string): Promise<Cursors> => {
  const read = await fromPromise(readFile(cursorFile(dataDir)), toIOError);
  return read.ok ? toCursors(read.value.toString()) : {};
};

/** get_mentions' next_since for this trip, so each mention is recalled once. */
export const readSince = async (dataDir: string, trip: string): Promise<string | null> => {
  const cursors = await readCursors(dataDir);
  return Object.hasOwn(cursors, trip) ? (cursors[trip] ?? null) : null;
};

const write = async (dataDir: string, cursors: Cursors): Promise<void> => {
  const temp = join(dataDir, `.mentions-${randomUUID()}.tmp`);
  await mkdir(dataDir, { recursive: true, mode: DIR_MODE });
  await writeFile(temp, JSON.stringify(cursors));
  await rename(temp, cursorFile(dataDir));
};

export const saveSince = async (dataDir: string, trip: string, since: string): Promise<Result<void, CursorError>> =>
  fromPromise(write(dataDir, { ...(await readCursors(dataDir)), [trip]: since }), toIOError);
