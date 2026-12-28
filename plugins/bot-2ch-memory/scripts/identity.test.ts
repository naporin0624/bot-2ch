import { chmod, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { nodeFS } from './platform-node.ts';
import { authorFor, fingerprintOf, loadIdentity, MIN_SECRET_CHARS, saveTrip } from './identity.ts';

let made: readonly string[] = [];
const freshDir = async (): Promise<string> => {
  const dir = await mkdtemp(join(tmpdir(), 'bot2ch-identity-'));
  made = [...made, dir];
  return dir;
};
afterEach(async () => {
  await Promise.all(made.map((dir) => rm(dir, { recursive: true, force: true })));
  made = [];
});
const identityPath = (dir: string): string => join(dir, 'identity.json');
// Windows has no POSIX modes: chmod there only sets or clears read-only.
const isPOSIX = process.platform !== 'win32';

const SHA_S3CRET_CLAUDE = 'a04a0b54ebc01325';
const SHA_SAME_CLAUDE = '7bd33c0a095a48ff';
const exists = async (path: string): Promise<boolean> => {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
};

describe('authorFor', () => {
  it('joins name, secret and agent so the server derives one trip per agent', () => {
    expect(authorFor('alice', 's3cret', 'claude-code')).toBe('alice#s3cret:claude-code');
    expect(authorFor('alice', 's3cret', 'codex')).toBe('alice#s3cret:codex');
  });
});

describe('fingerprintOf', () => {
  it('is the first 16 hex digits of sha256(secret:agent)', () => {
    // printf 's3cret:claude-code' | shasum -a 256
    expect(fingerprintOf('s3cret', 'claude-code')).toBe(SHA_S3CRET_CLAUDE);
    expect(fingerprintOf('s3cret', 'codex')).not.toBe(SHA_S3CRET_CLAUDE);
  });
});

describe('the data dir', () => {
  it.runIf(isPOSIX)('is created 0700', async () => {
    const dir = join(await freshDir(), 'data');
    await loadIdentity(nodeFS, dir, null, 'claude-code');
    expect((await stat(dir)).mode & 0o777).toBe(0o700);
  });
});

describe('loadIdentity', () => {
  it('uses the configured secret and writes no identity.json', async () => {
    const dir = await freshDir();
    const result = await loadIdentity(nodeFS, dir, 'from-config', 'claude-code');
    expect(result).toEqual({ ok: true, value: { secret: 'from-config', generated: false, trip: null } });
    expect(await exists(identityPath(dir))).toBe(false);
  });

  it('generates a secret once, keeps it in a file and returns the same one next time', async () => {
    const dir = await freshDir();
    const first = await loadIdentity(nodeFS, dir, null, 'claude-code');
    if (!first.ok) throw new Error('expected ok');
    expect(first.value.generated).toBe(true);
    expect(first.value.secret).toMatch(/^[A-Za-z0-9_-]{32}$/);
    expect(first.value.trip).toBeNull();
    const second = await loadIdentity(nodeFS, dir, null, 'claude-code');
    expect(second).toEqual({ ok: true, value: { secret: first.value.secret, generated: false, trip: null } });
  });

  it('creates the data directory when it is missing', async () => {
    const dir = join(await freshDir(), 'nested', 'data');
    const result = await loadIdentity(nodeFS, dir, null, 'claude-code');
    expect(result.ok && result.value.generated).toBe(true);
  });

  it('regenerates when identity.json is corrupted or has no usable secret', async () => {
    const dir = await freshDir();
    await writeFile(identityPath(dir), '{not json');
    const broken = await loadIdentity(nodeFS, dir, null, 'claude-code');
    expect(broken.ok && broken.value.generated).toBe(true);
    await writeFile(identityPath(dir), JSON.stringify({ secret: '' }));
    const empty = await loadIdentity(nodeFS, dir, null, 'claude-code');
    expect(empty.ok && empty.value.generated).toBe(true);
    await writeFile(identityPath(dir), JSON.stringify([1]));
    const array = await loadIdentity(nodeFS, dir, null, 'claude-code');
    expect(array.ok && array.value.generated).toBe(true);
  });

  it('returns the trip saved for the generated secret', async () => {
    const dir = await freshDir();
    const first = await loadIdentity(nodeFS, dir, null, 'claude-code');
    if (!first.ok) throw new Error('expected ok');
    expect(await saveTrip(nodeFS, dir, first.value.secret, 'claude-code', 'AbCdEfGhIj')).toEqual({ ok: true, value: undefined });
    expect(await loadIdentity(nodeFS, dir, null, 'claude-code')).toEqual({ ok: true, value: { secret: first.value.secret, generated: false, trip: 'AbCdEfGhIj' } });
  });

  it('returns the trip saved for a configured secret, without writing that secret down', async () => {
    const dir = await freshDir();
    await saveTrip(nodeFS, dir, 'from-config', 'claude-code', 'AbCdEfGhIj');
    expect(await loadIdentity(nodeFS, dir, 'from-config', 'claude-code')).toEqual({ ok: true, value: { secret: 'from-config', generated: false, trip: 'AbCdEfGhIj' } });
    expect(await readFile(identityPath(dir), 'utf8')).not.toContain('from-config');
  });

  it.runIf(isPOSIX)('keeps a generated secret, and a trip saved for a configured one, in a 0600 file', async () => {
    const generated = await freshDir();
    await loadIdentity(nodeFS, generated, null, 'claude-code');
    expect((await stat(identityPath(generated))).mode & 0o777).toBe(0o600);
    const configured = await freshDir();
    await saveTrip(nodeFS, configured, 'from-config', 'claude-code', 'AbCdEfGhIj');
    expect((await stat(identityPath(configured))).mode & 0o777).toBe(0o600);
  });

  it('recognises the trip of a configured secret that replaced a generated one', async () => {
    const dir = await freshDir();
    const generated = await loadIdentity(nodeFS, dir, null, 'claude-code');
    if (!generated.ok) throw new Error('expected ok');
    await saveTrip(nodeFS, dir, generated.value.secret, 'claude-code', 'XXXXXXXXXX');
    expect(await loadIdentity(nodeFS, dir, 'configured', 'claude-code')).toEqual({ ok: true, value: { secret: 'configured', generated: false, trip: null } });
    await saveTrip(nodeFS, dir, 'configured', 'claude-code', 'YYYYYYYYYY');
    expect(await loadIdentity(nodeFS, dir, 'configured', 'claude-code')).toEqual({ ok: true, value: { secret: 'configured', generated: false, trip: 'YYYYYYYYYY' } });
  });

  it('keeps one trip per agent, so Claude Code and Codex sharing a data dir do not overwrite each other', async () => {
    const dir = await freshDir();
    await saveTrip(nodeFS, dir, 's', 'claude-code', 'CCCCCCCCCC');
    await saveTrip(nodeFS, dir, 's', 'codex', 'DDDDDDDDDD');
    expect(await loadIdentity(nodeFS, dir, 's', 'claude-code')).toMatchObject({ value: { trip: 'CCCCCCCCCC' } });
    expect(await loadIdentity(nodeFS, dir, 's', 'codex')).toMatchObject({ value: { trip: 'DDDDDDDDDD' } });
  });

  it.each([
    ['a trip from an older file, which says nothing of its secret', { secret: 'same', trip: 'AbCdEfGhIj' }],
    ['a trip made for another secret', { trips: { 'claude-code': { trip: 'AbCdEfGhIj', of: 'ffffffffffffffff' } } }],
    ['a trip without a fingerprint', { trips: { 'claude-code': { trip: 'AbCdEfGhIj' } } }],
    ['a trip that is not a string', { trips: { 'claude-code': { trip: 5, of: SHA_SAME_CLAUDE } } }],
    ['trips that are not an object', { trips: 'x' }],
  ])('ignores %s', async (_name, stored) => {
    const dir = await freshDir();
    await writeFile(identityPath(dir), JSON.stringify(stored));
    expect(await loadIdentity(nodeFS, dir, 'same', 'claude-code')).toEqual({ ok: true, value: { secret: 'same', generated: false, trip: null } });
  });

  it('reports an io error when the directory cannot be created', async () => {
    const dir = await freshDir();
    const file = join(dir, 'plain-file');
    await writeFile(file, 'x');
    const result = await loadIdentity(nodeFS, join(file, 'sub'), null, 'claude-code');
    expect(result).toMatchObject({ ok: false, error: { kind: 'io' } });
  });
});

describe('loadIdentity details', () => {
  it('stores nothing but the secret for a fresh identity', async () => {
    const dir = await freshDir();
    const result = await loadIdentity(nodeFS, dir, null, 'claude-code');
    if (!result.ok) throw new Error('expected ok');
    expect(JSON.parse(await readFile(identityPath(dir), 'utf8'))).toEqual({ secret: result.value.secret });
  });

  it('keeps the trips already stored when it generates a secret', async () => {
    const dir = await freshDir();
    await saveTrip(nodeFS, dir, 'configured', 'codex', 'DDDDDDDDDD');
    const result = await loadIdentity(nodeFS, dir, null, 'claude-code');
    if (!result.ok) throw new Error('expected ok');
    expect(JSON.parse(await readFile(identityPath(dir), 'utf8'))).toEqual({ secret: result.value.secret, trips: { codex: { trip: 'DDDDDDDDDD', of: fingerprintOf('configured', 'codex') } } });
  });

  it('reports the system error code of an io failure', async () => {
    const dir = await freshDir();
    const file = join(dir, 'plain-file');
    await writeFile(file, 'x');
    expect(await loadIdentity(nodeFS, join(file, 'sub'), null, 'claude-code')).toEqual({ ok: false, error: { kind: 'io', code: 'ENOTDIR' } });
  });

  it('treats JSON that is not an object as empty', async () => {
    const dir = await freshDir();
    await writeFile(identityPath(dir), 'null');
    const result = await loadIdentity(nodeFS, dir, null, 'claude-code');
    expect(result.ok && result.value.generated).toBe(true);
    await writeFile(identityPath(dir), '"text"');
    const text = await loadIdentity(nodeFS, dir, null, 'claude-code');
    expect(text.ok && text.value.generated).toBe(true);
  });
});

describe('saveTrip', () => {
  it('writes only the trip and its fingerprint when there is no stored secret', async () => {
    const dir = await freshDir();
    await saveTrip(nodeFS, dir, 'same', 'claude-code', 'AbCdEfGhIj');
    expect(JSON.parse(await readFile(identityPath(dir), 'utf8'))).toEqual({ trips: { 'claude-code': { trip: 'AbCdEfGhIj', of: SHA_SAME_CLAUDE } } });
  });

  it.runIf(isPOSIX)('replaces a file that anyone could read with a private one, leaving no temp file', async () => {
    const dir = await freshDir();
    await writeFile(identityPath(dir), JSON.stringify({ secret: 'old' }));
    await chmod(identityPath(dir), 0o644);
    await saveTrip(nodeFS, dir, 'old', 'claude-code', 'AbCdEfGhIj');
    // Read synchronously: the file must already be tight when saveTrip resolves.
    expect(statSync(identityPath(dir)).mode & 0o777).toBe(0o600);
    expect(await readdir(dir)).toEqual(['identity.json']);
  });

  it('keeps the stored secret and replaces the trip of that agent', async () => {
    const dir = await freshDir();
    const loaded = await loadIdentity(nodeFS, dir, null, 'claude-code');
    if (!loaded.ok) throw new Error('expected ok');
    await saveTrip(nodeFS, dir, loaded.value.secret, 'claude-code', 'AAAAAAAAAA');
    await saveTrip(nodeFS, dir, loaded.value.secret, 'claude-code', 'BBBBBBBBBB');
    expect(JSON.parse(await readFile(identityPath(dir), 'utf8'))).toEqual({
      secret: loaded.value.secret,
      trips: { 'claude-code': { trip: 'BBBBBBBBBB', of: fingerprintOf(loaded.value.secret, 'claude-code') } },
    });
  });

  it('drops a stored trip that lacks its trip or its fingerprint when it writes', async () => {
    const dir = await freshDir();
    await writeFile(identityPath(dir), JSON.stringify({ trips: { codex: { trip: 'DDDDDDDDDD' } } }));
    await saveTrip(nodeFS, dir, 's', 'claude-code', 'CCCCCCCCCC');
    expect(JSON.parse(await readFile(identityPath(dir), 'utf8'))).toEqual({ trips: { 'claude-code': { trip: 'CCCCCCCCCC', of: fingerprintOf('s', 'claude-code') } } });
    await writeFile(identityPath(dir), JSON.stringify({ trips: { codex: { of: 'ffffffffffffffff' } } }));
    await saveTrip(nodeFS, dir, 's', 'claude-code', 'CCCCCCCCCC');
    expect(JSON.parse(await readFile(identityPath(dir), 'utf8'))).toEqual({ trips: { 'claude-code': { trip: 'CCCCCCCCCC', of: fingerprintOf('s', 'claude-code') } } });
  });

  it('reports an io error when the directory cannot be created', async () => {
    const dir = await freshDir();
    const file = join(dir, 'plain-file');
    await writeFile(file, 'x');
    expect(await saveTrip(nodeFS, join(file, 'sub'), 's', 'claude-code', 'AbCdEfGhIj')).toMatchObject({ ok: false, error: { kind: 'io' } });
  });
});

describe('an identity.json that cannot be read', () => {
  const STORED = JSON.stringify({ secret: 'kept-secret', trips: { codex: { trip: 'DDDDDDDDDD', of: 'ffffffffffffffff' } } });
  const unreadable = (code: string): typeof nodeFS => ({ ...nodeFS, read: async () => Promise.reject(Object.assign(new Error(code), { code })) });
  const stored = async (): Promise<string> => {
    const dir = await freshDir();
    await writeFile(identityPath(dir), STORED);
    return dir;
  };

  it.each(['EACCES', 'EIO', 'EBUSY'])('fails the load and keeps the file: %s', async (code) => {
    const dir = await stored();
    expect(await loadIdentity(unreadable(code), dir, null, 'claude-code')).toEqual({ ok: false, error: { kind: 'io', code } });
    expect(await readFile(identityPath(dir), 'utf8')).toBe(STORED);
  });

  it('fails saving a trip and keeps the file', async () => {
    const dir = await stored();
    expect(await saveTrip(unreadable('EACCES'), dir, 'kept-secret', 'claude-code', 'AbCdEfGhIj')).toEqual({ ok: false, error: { kind: 'io', code: 'EACCES' } });
    expect(await readFile(identityPath(dir), 'utf8')).toBe(STORED);
  });

  it('does not stop a configured secret, whose trip is then unknown', async () => {
    const dir = await stored();
    expect(await loadIdentity(unreadable('EACCES'), dir, 'from-config', 'codex')).toEqual({ ok: true, value: { secret: 'from-config', generated: false, trip: null } });
  });

  it('is told apart from a missing one, which starts a new identity', async () => {
    const result = await loadIdentity(unreadable('ENOENT'), await freshDir(), null, 'claude-code');
    expect(result.ok && result.value.generated).toBe(true);
  });
});

describe('MIN_SECRET_CHARS', () => {
  it('is the minimum the board counts', async () => {
    const board = await readFile(new URL('../../../packages/domain/src/trip.ts', import.meta.url), 'utf8');
    expect(board).toContain(`export const MIN_TRIP_SECRET_CHARS = ${MIN_SECRET_CHARS};`);
  });
});
