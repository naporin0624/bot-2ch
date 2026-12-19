import { chmodSync, existsSync, statSync, symlinkSync, utimesSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { SpoolEvent } from './events.ts';
import { isValidIdempotencyKey } from './mcp.ts';
import { err, ok } from './result.ts';
import { appendEvent, batchIDOf, claim, createFileThreadCache, discard, restore, STALE_FLUSH_MS } from './spool.ts';

let dataDir = '';
beforeEach(() => {
  dataDir = mkdtempSync(join(tmpdir(), 'bot2ch-spool-'));
});
afterEach(() => {
  rmSync(dataDir, { recursive: true, force: true });
});

const spoolFiles = (): string[] => (existsSync(join(dataDir, 'spool')) ? readdirSync(join(dataDir, 'spool')).sort() : []);
const at = (ms: number) => () => ms;
const KEY = 'o/r';
// sha256('o/r') in hex, first 16 characters
const PENDING = 'pending-964584196b5c2751-';
const FLUSHING = 'flushing-964584196b5c2751-';
const SESSION = 'session-964584196b5c2751-';
const ageFile = (name: string, mtimeMS: number): void => utimesSync(join(dataDir, 'spool', name), mtimeMS / 1000, mtimeMS / 1000);
const prompt: SpoolEvent = { kind: 'prompt', text: 'テストを直して' };
const edit: SpoolEvent = { kind: 'edit', path: 'a.ts' };
const writeSpool = (name: string, lines: readonly string[]): void => {
  mkdirSync(join(dataDir, 'spool'), { recursive: true });
  writeFileSync(join(dataDir, 'spool', name), lines.map((line) => `${line}\n`).join(''));
};

describe('appendEvent', () => {
  it('appends one JSON line per event to spool/<sessionID>.jsonl', async () => {
    expect(await appendEvent(dataDir, 's1', KEY, prompt)).toEqual(ok(undefined));
    expect(await appendEvent(dataDir, 's1', KEY, edit)).toEqual(ok(undefined));
    expect(readFileSync(join(dataDir, 'spool', `${SESSION}s1.jsonl`), 'utf8')).toBe(`${JSON.stringify(prompt)}\n${JSON.stringify(edit)}\n`);
  });

  it('creates missing parent directories of the spool', async () => {
    const nested = join(dataDir, 'a', 'b');
    expect(await appendEvent(nested, 's1', KEY, prompt)).toEqual(ok(undefined));
    expect(readFileSync(join(nested, 'spool', `${SESSION}s1.jsonl`), 'utf8')).toBe(`${JSON.stringify(prompt)}\n`);
  });

  it('fails as a value when the data dir is a file', async () => {
    const file = join(dataDir, 'file');
    writeFileSync(file, '');
    expect(await appendEvent(file, 's1', KEY, prompt)).toMatchObject({ ok: false, error: { kind: 'io' } });
  });
});

describe('batchIDOf', () => {
  it('joins the session ID and the claim time', () => {
    expect(batchIDOf('s1', 1000)).toBe('s1-1000');
  });

  it.each([
    ['a/b', 'slash'],
    ['a.b', 'dot'],
    ['日本語', 'non-ASCII'],
    ['pending-x', 'the pending prefix'],
    ['flushing-x', 'the flushing prefix'],
    ['x'.repeat(65), 'over 64 characters'],
    ['', 'empty'],
    ['pending-', 'the bare pending prefix'],
  ])('hashes %j (%s) to 16 hex characters and keeps the time', (sessionID) => {
    expect(batchIDOf(sessionID, 1000)).toMatch(/^[0-9a-f]{16}-1000$/);
  });

  it('keeps an ID that only contains a reserved word after its start', () => {
    expect(batchIDOf('my-pending-x', 1)).toBe('my-pending-x-1');
    expect(batchIDOf('my-flushing-x', 1)).toBe('my-flushing-x-1');
  });

  it('keeps a 64-character safe ID as it is', () => {
    const id = `${'A'.repeat(32)}_${'z'.repeat(29)}-9`;
    expect(id).toHaveLength(64);
    expect(batchIDOf(id, 1)).toBe(`${id}-1`);
  });

  it('hashes different unsafe IDs apart and the same one alike', () => {
    expect(batchIDOf('a/b', 1)).toBe(batchIDOf('a/b', 1));
    expect(batchIDOf('a/b', 1)).not.toBe(batchIDOf('a/c', 1));
  });

  it('always makes a valid idempotency key', () => {
    expect(isValidIdempotencyKey(`mem-${batchIDOf('x'.repeat(200), Date.now())}`)).toBe(true);
    expect(isValidIdempotencyKey(`mem-${batchIDOf('A'.repeat(64), Date.now())}`)).toBe(true);
  });
});

describe('claim', () => {
  it('returns null when nothing was spooled', async () => {
    expect(await claim(dataDir, 's1', KEY, at(1000))).toEqual(ok(null));
  });

  it('renames the session spool to flushing-<batchID> and returns its events', async () => {
    await appendEvent(dataDir, 's1', KEY, prompt);
    await appendEvent(dataDir, 's1', KEY, edit);
    expect(await claim(dataDir, 's1', KEY, at(1000))).toEqual(ok({ batchID: 's1-1000', events: [prompt, edit] }));
    expect(spoolFiles()).toEqual([`${FLUSHING}s1-1000.jsonl`]);
    expect(Math.round(statSync(join(dataDir, 'spool', `${FLUSHING}s1-1000.jsonl`)).mtimeMs)).toBe(1000);
  });

  it('spools and claims a session whose ID is not filename-safe', async () => {
    await appendEvent(dataDir, '../evil', KEY, prompt);
    const claimed = await claim(dataDir, '../evil', KEY, at(7));
    expect(claimed).toEqual(ok({ batchID: batchIDOf('../evil', 7), events: [prompt] }));
    expect(existsSync(join(dataDir, 'evil.jsonl'))).toBe(false);
    expect(existsSync(join(dataDir, `${SESSION}..`))).toBe(false);
  });

  it('gives the events to only one of two concurrent claims', async () => {
    await appendEvent(dataDir, 's1', KEY, prompt);
    const first = claim(dataDir, 's1', KEY, at(1000));
    const second = claim(dataDir, 's1', KEY, at(1001));
    const results = [await first, await second];
    const winners = results.filter((result) => result.ok && result.value !== null);
    expect(winners).toHaveLength(1);
    expect(results.filter((result) => result.ok && result.value === null)).toHaveLength(1);
  });

  it('skips lines that are not spool events', async () => {
    writeSpool(`${SESSION}s1.jsonl`, [
      'not json',
      '',
      JSON.stringify({ kind: 'prompt' }),
      JSON.stringify({ kind: 'edit', path: 3 }),
      JSON.stringify({ kind: 'command', command: null }),
      JSON.stringify({ kind: 'tool' }),
      JSON.stringify({ kind: 'last', text: 1 }),
      JSON.stringify({ kind: 'other', text: 'x' }),
      JSON.stringify({ kind: 'constructor', text: 'x' }),
      JSON.stringify({ text: 'no kind' }),
      JSON.stringify(['prompt']),
      'null',
      '"prompt"',
      '5',
      JSON.stringify({ kind: 'command', command: 'pnpm test', extra: 1 }),
      JSON.stringify({ kind: 'tool', name: 'Read' }),
      JSON.stringify({ kind: 'last', text: 'done' }),
      JSON.stringify(edit),
      JSON.stringify(prompt),
    ]);
    expect(await claim(dataDir, 's1', KEY, at(1))).toEqual(
      ok({
        batchID: 's1-1',
        events: [{ kind: 'command', command: 'pnpm test' }, { kind: 'tool', name: 'Read' }, { kind: 'last', text: 'done' }, edit, prompt],
      }),
    );
  });

  it('takes the session spool before a restored batch, which keeps its batch ID', async () => {
    await appendEvent(dataDir, 's1', KEY, prompt);
    await claim(dataDir, 's1', KEY, at(1000));
    expect(await restore(dataDir, 's1-1000', KEY)).toEqual(ok(undefined));
    expect(spoolFiles()).toEqual([`${PENDING}s1-1000.jsonl`]);
    await appendEvent(dataDir, 's2', KEY, edit);
    expect(await claim(dataDir, 's2', KEY, at(2000))).toEqual(ok({ batchID: 's2-2000', events: [edit] }));
    expect(await claim(dataDir, 's2', KEY, at(3000))).toEqual(ok({ batchID: 's1-1000', events: [prompt] }));
  });

  it('reclaims the batch of a flush that crashed, keeping its batch ID, and leaves a live one alone', async () => {
    writeSpool(`${FLUSHING}dead-1.jsonl`, [JSON.stringify(prompt)]);
    writeSpool(`${FLUSHING}live-2.jsonl`, [JSON.stringify(edit)]);
    writeSpool('flushing-0000000000000000-other-3.jsonl', [JSON.stringify(edit)]);
    ageFile(`${FLUSHING}dead-1.jsonl`, 0);
    ageFile(`${FLUSHING}live-2.jsonl`, 1);
    ageFile('flushing-0000000000000000-other-3.jsonl', 0);
    const now = STALE_FLUSH_MS + 1;
    expect(await claim(dataDir, 's9', KEY, at(now))).toEqual(ok({ batchID: 'dead-1', events: [prompt] }));
    expect(Math.round(statSync(join(dataDir, 'spool', `${FLUSHING}dead-1.jsonl`)).mtimeMs)).toBe(now);
    expect(await claim(dataDir, 's9', KEY, at(now))).toEqual(ok(null));
    expect(spoolFiles()).toEqual(['flushing-0000000000000000-other-3.jsonl', `${FLUSHING}dead-1.jsonl`, `${FLUSHING}live-2.jsonl`]);
  });

  it('counts a flush as crashed only after more than STALE_FLUSH_MS', async () => {
    expect(STALE_FLUSH_MS).toBe(300_000);
    writeSpool(`${FLUSHING}edge-1.jsonl`, [JSON.stringify(prompt)]);
    ageFile(`${FLUSHING}edge-1.jsonl`, 0);
    expect(await claim(dataDir, 's9', KEY, at(STALE_FLUSH_MS))).toEqual(ok(null));
    expect(await claim(dataDir, 's9', KEY, at(STALE_FLUSH_MS + 1))).toEqual(ok({ batchID: 'edge-1', events: [prompt] }));
  });

  it('takes restored batches before the batches of crashed flushes', async () => {
    writeSpool(`${PENDING}b-5.jsonl`, [JSON.stringify(edit)]);
    writeSpool(`${FLUSHING}a-3.jsonl`, [JSON.stringify(prompt)]);
    ageFile(`${FLUSHING}a-3.jsonl`, 0);
    const now = at(STALE_FLUSH_MS + 1);
    expect(await claim(dataDir, 's9', KEY, now)).toEqual(ok({ batchID: 'b-5', events: [edit] }));
    expect(spoolFiles()).toEqual([`${FLUSHING}a-3.jsonl`, `${FLUSHING}b-5.jsonl`]);
    expect(await claim(dataDir, 's9', KEY, now)).toEqual(ok({ batchID: 'a-3', events: [prompt] }));
  });

  it('takes the spool of an idle session of the same project last, under a new batch ID', async () => {
    writeSpool(`${PENDING}p-9.jsonl`, [JSON.stringify(edit)]);
    await appendEvent(dataDir, 's2', KEY, prompt);
    await appendEvent(dataDir, 's3', 'o/other', prompt);
    ageFile(`${SESSION}s2.jsonl`, 0);
    ageFile('session-9a638de5d6060530-s3.jsonl', 0);
    const now = STALE_FLUSH_MS + 1;
    expect(await claim(dataDir, 's1', KEY, at(now))).toEqual(ok({ batchID: 'p-9', events: [edit] }));
    expect(await claim(dataDir, 's1', KEY, at(now))).toEqual(ok({ batchID: `s2-${now}`, events: [prompt] }));
    expect(await claim(dataDir, 's1', KEY, at(now))).toEqual(ok(null));
    expect(spoolFiles()).toEqual([`${FLUSHING}p-9.jsonl`, `${FLUSHING}s2-${now}.jsonl`, 'session-9a638de5d6060530-s3.jsonl']);
  });

  it('leaves the spool of a session that wrote within STALE_FLUSH_MS', async () => {
    await appendEvent(dataDir, 's2', KEY, prompt);
    ageFile(`${SESSION}s2.jsonl`, 0);
    expect(await claim(dataDir, 's1', KEY, at(STALE_FLUSH_MS))).toEqual(ok(null));
    expect(spoolFiles()).toEqual([`${SESSION}s2.jsonl`]);
    expect(await claim(dataDir, 's1', KEY, at(STALE_FLUSH_MS + 1))).toEqual(ok({ batchID: `s2-${STALE_FLUSH_MS + 1}`, events: [prompt] }));
  });

  it('takes crashed batches oldest first by claim time', async () => {
    writeSpool(`${FLUSHING}a-5.jsonl`, [JSON.stringify(edit)]);
    writeSpool(`${FLUSHING}b-3.jsonl`, [JSON.stringify(prompt)]);
    ageFile(`${FLUSHING}a-5.jsonl`, 0);
    ageFile(`${FLUSHING}b-3.jsonl`, 0);
    expect(await claim(dataDir, 's9', KEY, at(STALE_FLUSH_MS + 1))).toEqual(ok({ batchID: 'b-3', events: [prompt] }));
  });

  it('skips a listed spool file it cannot stat', async () => {
    mkdirSync(join(dataDir, 'spool'), { recursive: true });
    symlinkSync(join(dataDir, 'nowhere'), join(dataDir, 'spool', `${SESSION}ghost.jsonl`));
    symlinkSync(join(dataDir, 'nowhere'), join(dataDir, 'spool', `${FLUSHING}ghost-1.jsonl`));
    expect(await claim(dataDir, 's9', KEY, at(10 * STALE_FLUSH_MS))).toEqual(ok(null));
  });

  it('gives each of two concurrent claims its own idle session spool', async () => {
    await appendEvent(dataDir, 'a', KEY, prompt);
    await appendEvent(dataDir, 'b', KEY, edit);
    ageFile(`${SESSION}a.jsonl`, 0);
    ageFile(`${SESSION}b.jsonl`, 0);
    const now = at(STALE_FLUSH_MS + 1);
    const first = claim(dataDir, 's9', KEY, now);
    const second = claim(dataDir, 's9', KEY, now);
    const events = [await first, await second].map((result) => (result.ok ? result.value?.events[0]?.kind : 'error'));
    expect(events.sort((x, y) => String(x).localeCompare(String(y)))).toEqual(['edit', 'prompt']);
  });

  it('takes the oldest idle session spool first', async () => {
    await appendEvent(dataDir, 'b', KEY, prompt);
    await appendEvent(dataDir, 'a', KEY, edit);
    ageFile(`${SESSION}a.jsonl`, 20);
    ageFile(`${SESSION}b.jsonl`, 10);
    const now = at(STALE_FLUSH_MS + 100);
    expect(await claim(dataDir, 's1', KEY, now)).toMatchObject(ok({ events: [prompt] }));
    expect(await claim(dataDir, 's1', KEY, now)).toMatchObject(ok({ events: [edit] }));
  });

  it('does not take a just-claimed batch for a crashed one', async () => {
    await appendEvent(dataDir, 's1', KEY, prompt);
    const later = Date.now() + 10 * STALE_FLUSH_MS;
    expect(await claim(dataDir, 's1', KEY, at(later))).toEqual(ok({ batchID: `s1-${later}`, events: [prompt] }));
    expect(await claim(dataDir, 's2', KEY, at(later))).toEqual(ok(null));
  });

  it('claims a restored batch only for its own project', async () => {
    await appendEvent(dataDir, 's1', KEY, prompt);
    await claim(dataDir, 's1', KEY, at(1000));
    await restore(dataDir, 's1-1000', KEY);
    expect(await claim(dataDir, 's2', 'o/other', at(2000))).toEqual(ok(null));
    expect(spoolFiles()).toEqual([`${PENDING}s1-1000.jsonl`]);
    expect(await claim(dataDir, 's2', KEY, at(2000))).toEqual(ok({ batchID: 's1-1000', events: [prompt] }));
  });

  it('takes the oldest restored batch first by its claim time', async () => {
    writeSpool(`${PENDING}a-10.jsonl`, [JSON.stringify(edit)]);
    writeSpool(`${PENDING}b-5.jsonl`, [JSON.stringify(prompt)]);
    writeSpool(`${PENDING}c-7.jsonl`, [JSON.stringify(prompt)]);
    writeSpool('flushing-z-1.jsonl', [JSON.stringify(prompt)]);
    writeSpool(`${PENDING}ignored.txt`, [JSON.stringify(prompt)]);
    expect(await claim(dataDir, 's9', KEY, at(1))).toEqual(ok({ batchID: 'b-5', events: [prompt] }));
    expect(await claim(dataDir, 's9', KEY, at(1))).toEqual(ok({ batchID: 'c-7', events: [prompt] }));
    expect(await claim(dataDir, 's9', KEY, at(1))).toEqual(ok({ batchID: 'a-10', events: [edit] }));
    expect(await claim(dataDir, 's9', KEY, at(1))).toEqual(ok(null));
  });

  it('reads the claim time from the last dash of the batch ID, and none as 0', async () => {
    writeSpool(`${PENDING}a-1-10.jsonl`, [JSON.stringify(edit)]);
    writeSpool(`${PENDING}b-5.jsonl`, [JSON.stringify(prompt)]);
    writeSpool(`${PENDING}c-1.jsonl`, [JSON.stringify(prompt)]);
    writeSpool(`${PENDING}nostamp.jsonl`, [JSON.stringify(edit)]);
    const order = [];
    for (let i = 0; i < 4; i++) {
      const claimed = await claim(dataDir, 's9', KEY, at(1));
      order.push(claimed.ok ? claimed.value?.batchID : 'error');
    }
    expect(order).toEqual(['nostamp', 'c-1', 'b-5', 'a-1-10']);
  });

  it('moves on to the next restored batch when another flush took the oldest', async () => {
    writeSpool(`${PENDING}a-1.jsonl`, [JSON.stringify(prompt)]);
    writeSpool(`${PENDING}b-2.jsonl`, [JSON.stringify(edit)]);
    const first = claim(dataDir, 's9', KEY, at(1));
    const second = claim(dataDir, 's9', KEY, at(1));
    const ids = [await first, await second].map((result) => (result.ok ? result.value?.batchID : 'error'));
    expect(ids.sort((a, b) => String(a).localeCompare(String(b)))).toEqual(['a-1', 'b-2']);
  });

  it('fails as a value when the claim rename fails for a reason other than a missing file', async () => {
    await appendEvent(dataDir, 's1', KEY, prompt);
    mkdirSync(join(dataDir, 'spool', `${FLUSHING}s1-1.jsonl`, 'child'), { recursive: true });
    expect(await claim(dataDir, 's1', KEY, at(1))).toEqual(err({ kind: 'io', code: expect.any(String) }));
    expect(existsSync(join(dataDir, 'spool', `${SESSION}s1.jsonl`))).toBe(true);
  });

  it('fails as a value when the spool dir cannot be listed', async () => {
    writeSpool(`${PENDING}a-1.jsonl`, [JSON.stringify(prompt)]);
    chmodSync(join(dataDir, 'spool'), 0o300);
    try {
      expect(await claim(dataDir, 's9', KEY, at(1))).toEqual(err({ kind: 'io', code: 'EACCES' }));
    } finally {
      chmodSync(join(dataDir, 'spool'), 0o700);
    }
  });

  it('fails as a value when the spool path is a file', async () => {
    writeFileSync(join(dataDir, 'spool'), '');
    expect(await claim(dataDir, 's1', KEY, at(1))).toMatchObject({ ok: false, error: { kind: 'io' } });
  });

  it('puts a batch it could not read back as pending', async () => {
    mkdirSync(join(dataDir, 'spool', `${SESSION}s1.jsonl`), { recursive: true });
    expect(await claim(dataDir, 's1', KEY, at(4))).toMatchObject({ ok: false, error: { kind: 'io' } });
    expect(spoolFiles()).toEqual([`${PENDING}s1-4.jsonl`]);
  });
});

describe('restore and discard', () => {
  it('restore is a no-op for a batch that is gone', async () => {
    expect(await restore(dataDir, 'missing-1', KEY)).toEqual(ok(undefined));
  });

  it('restore fails as a value on other errors', async () => {
    writeSpool(`${FLUSHING}s1-1.jsonl`, [JSON.stringify(prompt)]);
    mkdirSync(join(dataDir, 'spool', `${PENDING}s1-1.jsonl`, 'child'), { recursive: true });
    expect(await restore(dataDir, 's1-1', KEY)).toMatchObject({ ok: false, error: { kind: 'io' } });
  });

  it('discard deletes the flushing file and tolerates a missing one', async () => {
    await appendEvent(dataDir, 's1', KEY, prompt);
    await claim(dataDir, 's1', KEY, at(1));
    expect(await discard(dataDir, 's1-1', KEY)).toEqual(ok(undefined));
    expect(spoolFiles()).toEqual([]);
    expect(await discard(dataDir, 's1-1', KEY)).toEqual(ok(undefined));
  });

  it('discard fails as a value on other errors', async () => {
    mkdirSync(join(dataDir, 'spool', `${FLUSHING}s1-1.jsonl`, 'child'), { recursive: true });
    expect(await discard(dataDir, 's1-1', KEY)).toMatchObject({ ok: false, error: { kind: 'io' } });
  });
});

describe('createFileThreadCache', () => {
  it('returns null for an unknown key and when threads.json is missing', () => {
    expect(createFileThreadCache(dataDir).get('o/r')).toBeNull();
  });

  it('persists refs in threads.json across instances', () => {
    createFileThreadCache(dataDir).set('o/r', { threadID: 'T1', part: 1 });
    createFileThreadCache(dataDir).set('o/s', { threadID: 'T9', part: 2 });
    const cache = createFileThreadCache(dataDir);
    expect(cache.get('o/r')).toEqual({ threadID: 'T1', part: 1 });
    expect(cache.get('o/s')).toEqual({ threadID: 'T9', part: 2 });
    expect(JSON.parse(readFileSync(join(dataDir, 'threads.json'), 'utf8'))).toEqual({ 'o/r': { threadID: 'T1', part: 1 }, 'o/s': { threadID: 'T9', part: 2 } });
    expect(readdirSync(dataDir)).toEqual(['threads.json']);
  });

  it('deletes one key and keeps the others', () => {
    const cache = createFileThreadCache(dataDir);
    cache.set('o/r', { threadID: 'T1', part: 1 });
    cache.set('o/s', { threadID: 'T2', part: 1 });
    cache.delete('o/r');
    cache.delete('o/missing');
    expect(createFileThreadCache(dataDir).get('o/r')).toBeNull();
    expect(JSON.parse(readFileSync(join(dataDir, 'threads.json'), 'utf8'))).toEqual({ 'o/s': { threadID: 'T2', part: 1 } });
  });

  it('swallows a failed delete', () => {
    const file = join(dataDir, 'file');
    writeFileSync(file, '');
    expect(() => createFileThreadCache(file).delete('o/r')).not.toThrow();
  });

  it('overwrites the ref of a key', () => {
    const cache = createFileThreadCache(dataDir);
    cache.set('o/r', { threadID: 'T1', part: 1 });
    cache.set('o/r', { threadID: 'T2', part: 2 });
    expect(cache.get('o/r')).toEqual({ threadID: 'T2', part: 2 });
  });

  it('creates the data dir when it is missing', () => {
    const nested = join(dataDir, 'a', 'b');
    createFileThreadCache(nested).set('o/r', { threadID: 'T1', part: 1 });
    expect(createFileThreadCache(nested).get('o/r')).toEqual({ threadID: 'T1', part: 1 });
  });

  it('reads an unreadable threads.json as empty and replaces it on set', () => {
    writeFileSync(join(dataDir, 'threads.json'), '{not json');
    const cache = createFileThreadCache(dataDir);
    expect(cache.get('o/r')).toBeNull();
    cache.set('o/r', { threadID: 'T1', part: 1 });
    expect(cache.get('o/r')).toEqual({ threadID: 'T1', part: 1 });
  });

  it.each([
    ['an array', []],
    ['null', null],
    ['a string', 'x'],
    ['a number', 5],
  ])('reads %s as empty', (_name, value) => {
    writeFileSync(join(dataDir, 'threads.json'), JSON.stringify(value));
    expect(createFileThreadCache(dataDir).get('0')).toBeNull();
  });

  it('ignores malformed entries and inherited keys', () => {
    writeFileSync(
      join(dataDir, 'threads.json'),
      JSON.stringify({
        ok: { threadID: 'T1', part: 1 },
        noID: { part: 1 },
        badID: { threadID: 1, part: 1 },
        zero: { threadID: 'T', part: 0 },
        fraction: { threadID: 'T', part: 1.5 },
        text: { threadID: 'T', part: '2' },
        list: ['T', 1],
        str: 'T1',
        none: null,
      }),
    );
    const cache = createFileThreadCache(dataDir);
    expect(cache.get('ok')).toEqual({ threadID: 'T1', part: 1 });
    for (const key of ['noID', 'badID', 'zero', 'fraction', 'text', 'list', 'str', 'none', 'constructor', 'toString']) expect(cache.get(key)).toBeNull();
    cache.set('new', { threadID: 'T2', part: 2 });
    expect(JSON.parse(readFileSync(join(dataDir, 'threads.json'), 'utf8'))).toEqual({ ok: { threadID: 'T1', part: 1 }, new: { threadID: 'T2', part: 2 } });
  });

  it('swallows a failed write', () => {
    const file = join(dataDir, 'file');
    writeFileSync(file, '');
    const cache = createFileThreadCache(file);
    expect(() => cache.set('o/r', { threadID: 'T1', part: 1 })).not.toThrow();
    expect(cache.get('o/r')).toBeNull();
  });
});
