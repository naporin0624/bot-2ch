import { chmod, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { authorFor, loadIdentity, saveTrip } from './identity.ts';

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

describe('the data dir', () => {
  it('is created 0700', async () => {
    const dir = join(await freshDir(), 'data');
    await loadIdentity(dir, null);
    expect((await stat(dir)).mode & 0o777).toBe(0o700);
  });
});

describe('loadIdentity', () => {
  it('uses the configured secret and writes no identity.json', async () => {
    const dir = await freshDir();
    const result = await loadIdentity(dir, 'from-config');
    expect(result).toEqual({ ok: true, value: { secret: 'from-config', generated: false, trip: null } });
    expect(await exists(identityPath(dir))).toBe(false);
  });

  it('generates a secret once, keeps it in a 0600 file and returns the same one next time', async () => {
    const dir = await freshDir();
    const first = await loadIdentity(dir, null);
    if (!first.ok) throw new Error('expected ok');
    expect(first.value.generated).toBe(true);
    expect(first.value.secret).toMatch(/^[A-Za-z0-9_-]{32}$/);
    expect(first.value.trip).toBeNull();
    expect((await stat(identityPath(dir))).mode & 0o777).toBe(0o600);
    const second = await loadIdentity(dir, null);
    expect(second).toEqual({ ok: true, value: { secret: first.value.secret, generated: false, trip: null } });
  });

  it('creates the data directory when it is missing', async () => {
    const dir = join(await freshDir(), 'nested', 'data');
    const result = await loadIdentity(dir, null);
    expect(result.ok && result.value.generated).toBe(true);
  });

  it('regenerates when identity.json is corrupted or has no usable secret', async () => {
    const dir = await freshDir();
    await writeFile(identityPath(dir), '{not json');
    const broken = await loadIdentity(dir, null);
    expect(broken.ok && broken.value.generated).toBe(true);
    await writeFile(identityPath(dir), JSON.stringify({ secret: '' }));
    const empty = await loadIdentity(dir, null);
    expect(empty.ok && empty.value.generated).toBe(true);
    await writeFile(identityPath(dir), JSON.stringify([1]));
    const array = await loadIdentity(dir, null);
    expect(array.ok && array.value.generated).toBe(true);
  });

  it('returns the saved trip together with the stored secret', async () => {
    const dir = await freshDir();
    const first = await loadIdentity(dir, null);
    if (!first.ok) throw new Error('expected ok');
    expect(await saveTrip(dir, 'AbCdEfGhIj')).toEqual({ ok: true, value: undefined });
    expect(await loadIdentity(dir, null)).toEqual({ ok: true, value: { secret: first.value.secret, generated: false, trip: 'AbCdEfGhIj' } });
  });

  it('returns the saved trip for a configured secret too, and keeps the file private', async () => {
    const dir = await freshDir();
    await saveTrip(dir, 'AbCdEfGhIj');
    expect(await loadIdentity(dir, 'from-config')).toEqual({ ok: true, value: { secret: 'from-config', generated: false, trip: 'AbCdEfGhIj' } });
    expect((await stat(identityPath(dir))).mode & 0o777).toBe(0o600);
  });

  it('ignores a stored trip that was made for another secret', async () => {
    const dir = await freshDir();
    await writeFile(identityPath(dir), JSON.stringify({ secret: 'old', trip: 'AbCdEfGhIj' }));
    expect(await loadIdentity(dir, 'new')).toEqual({ ok: true, value: { secret: 'new', generated: false, trip: null } });
  });

  it('reports an io error when the directory cannot be created', async () => {
    const dir = await freshDir();
    const file = join(dir, 'plain-file');
    await writeFile(file, 'x');
    const result = await loadIdentity(join(file, 'sub'), null);
    expect(result).toMatchObject({ ok: false, error: { kind: 'io' } });
  });
});

describe('loadIdentity details', () => {
  it('stores nothing but the secret for a fresh identity', async () => {
    const dir = await freshDir();
    const result = await loadIdentity(dir, null);
    if (!result.ok) throw new Error('expected ok');
    expect(JSON.parse(await readFile(identityPath(dir), 'utf8'))).toEqual({ secret: result.value.secret });
  });

  it('keeps the trip of a file written for the same configured secret', async () => {
    const dir = await freshDir();
    await writeFile(identityPath(dir), JSON.stringify({ secret: 'same', trip: 'AbCdEfGhIj' }));
    expect(await loadIdentity(dir, 'same')).toEqual({ ok: true, value: { secret: 'same', generated: false, trip: 'AbCdEfGhIj' } });
  });

  it('reports the system error code of an io failure', async () => {
    const dir = await freshDir();
    const file = join(dir, 'plain-file');
    await writeFile(file, 'x');
    expect(await loadIdentity(join(file, 'sub'), null)).toEqual({ ok: false, error: { kind: 'io', code: 'ENOTDIR' } });
  });

  it('treats JSON that is not an object as empty', async () => {
    const dir = await freshDir();
    await writeFile(identityPath(dir), 'null');
    const result = await loadIdentity(dir, null);
    expect(result.ok && result.value.generated).toBe(true);
    await writeFile(identityPath(dir), '"text"');
    const text = await loadIdentity(dir, null);
    expect(text.ok && text.value.generated).toBe(true);
  });
});

describe('saveTrip', () => {
  it('writes only the trip when there is no stored secret', async () => {
    const dir = await freshDir();
    await saveTrip(dir, 'AbCdEfGhIj');
    expect(JSON.parse(await readFile(identityPath(dir), 'utf8'))).toEqual({ trip: 'AbCdEfGhIj' });
  });

  it('tightens an existing file that anyone could read', async () => {
    const dir = await freshDir();
    await writeFile(identityPath(dir), JSON.stringify({ secret: 'old' }));
    await chmod(identityPath(dir), 0o644);
    await saveTrip(dir, 'AbCdEfGhIj');
    // Read synchronously: the file must already be tight when saveTrip resolves.
    expect(statSync(identityPath(dir)).mode & 0o777).toBe(0o600);
  });

  it('keeps the stored secret and replaces the trip', async () => {
    const dir = await freshDir();
    await loadIdentity(dir, null);
    const before = JSON.parse(await readFile(identityPath(dir), 'utf8')) as { secret: string };
    await saveTrip(dir, 'AAAAAAAAAA');
    await saveTrip(dir, 'BBBBBBBBBB');
    expect(JSON.parse(await readFile(identityPath(dir), 'utf8'))).toEqual({ secret: before.secret, trip: 'BBBBBBBBBB' });
  });

  it('reports an io error when the directory cannot be created', async () => {
    const dir = await freshDir();
    const file = join(dir, 'plain-file');
    await writeFile(file, 'x');
    expect(await saveTrip(join(file, 'sub'), 'AbCdEfGhIj')).toMatchObject({ ok: false, error: { kind: 'io' } });
  });
});
