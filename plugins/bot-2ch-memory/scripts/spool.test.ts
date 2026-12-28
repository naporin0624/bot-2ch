import { appendFileSync, chmodSync, existsSync, statSync, symlinkSync, utimesSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, normalize } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { nodeFS } from './platform-node.ts';
import { failingFS, recordingFS } from './platform.fixture.ts';
import { windowsLikeFS } from './windows-fs.fixture.ts';
import type { SpoolEvent } from './events.ts';
import { isValidIdempotencyKey } from './mcp.ts';
import { err, ok } from './result.ts';
import { appendEvent, appendMeta, asideCount, batchIDOf, claim, createFileThreadCache, discard, REFUSED_RETRY_MS, restore, setAside, STALE_FLUSH_MS } from './spool.ts';

let dataDir = '';
beforeEach(() => {
  dataDir = mkdtempSync(join(tmpdir(), 'bot2ch-spool-'));
});
afterEach(() => {
  rmSync(dataDir, { recursive: true, force: true });
});

const spoolFiles = (): string[] => (existsSync(join(dataDir, 'spool')) ? readdirSync(join(dataDir, 'spool')).sort() : []);
const at = (ms: number) => () => ms;
// Windows has no POSIX modes: chmod there only sets or clears read-only.
const isPOSIX = process.platform !== 'win32';

const KEY = 'o/r';
// sha256('o/r') in hex, first 16 characters
const PENDING = 'pending-964584196b5c2751-';
const FLUSHING = 'flushing-964584196b5c2751-';
const SESSION = 'session-964584196b5c2751-';
const REFUSED = 'refused-964584196b5c2751-';
const lines = (events: readonly SpoolEvent[]): string => events.map((event) => `${JSON.stringify(event)}\n`).join('');
const batch = (batchID: string, events: SpoolEvent[]) => ({ batchID, events, meta: null, bytes: Buffer.byteLength(lines(events)) });
const rescue = (events: SpoolEvent[], sessionID = 's1') => ({ sessionID, bytes: Buffer.byteLength(lines(events)) });
const readSpool = (name: string): string => (existsSync(join(dataDir, 'spool', name)) ? readFileSync(join(dataDir, 'spool', name), 'utf8') : '');
const ageFile = (name: string, mtimeMS: number): void => utimesSync(join(dataDir, 'spool', name), mtimeMS / 1000, mtimeMS / 1000);
const prompt: SpoolEvent = { kind: 'prompt', text: 'テストを直して' };
const edit: SpoolEvent = { kind: 'edit', path: 'a.ts' };
const writeSpool = (name: string, lines: readonly string[]): void => {
  mkdirSync(join(dataDir, 'spool'), { recursive: true });
  writeFileSync(join(dataDir, 'spool', name), lines.map((line) => `${line}\n`).join(''));
};

describe('appendEvent', () => {
  it('appends one JSON line per event to spool/<sessionID>.jsonl', async () => {
    expect(await appendEvent(nodeFS, dataDir, 's1', KEY, prompt)).toEqual(ok(undefined));
    expect(await appendEvent(nodeFS, dataDir, 's1', KEY, edit)).toEqual(ok(undefined));
    expect(readFileSync(join(dataDir, 'spool', `${SESSION}s1.jsonl`), 'utf8')).toBe(`${JSON.stringify(prompt)}\n${JSON.stringify(edit)}\n`);
  });

  it('creates missing parent directories of the spool', async () => {
    const nested = join(dataDir, 'a', 'b');
    expect(await appendEvent(nodeFS, nested, 's1', KEY, prompt)).toEqual(ok(undefined));
    expect(readFileSync(join(nested, 'spool', `${SESSION}s1.jsonl`), 'utf8')).toBe(`${JSON.stringify(prompt)}\n`);
  });

  it.runIf(isPOSIX)('creates the thread cache data dir 0700', async () => {
    const nested = join(dataDir, 'cache');
    await createFileThreadCache(nodeFS, nested, 'memory').set('o/r', { threadID: 'th_1', part: 1 });
    expect(statSync(nested).mode & 0o777).toBe(0o700);
  });

  it.runIf(isPOSIX)('keeps the spool private: the data and spool dirs 0700, the spool file 0600', async () => {
    const nested = join(dataDir, 'data');
    await appendEvent(nodeFS, nested, 's1', 'o/r', { kind: 'prompt', text: 'p' });
    const mode = (path: string): number => statSync(path).mode & 0o777;
    expect(mode(nested)).toBe(0o700);
    expect(mode(join(nested, 'spool'))).toBe(0o700);
    expect(readdirSync(join(nested, 'spool')).map((name) => mode(join(nested, 'spool', name)))).toEqual([0o600]);
  });

  it('fails as a value when the data dir is a file', async () => {
    const file = join(dataDir, 'file');
    writeFileSync(file, '');
    expect(await appendEvent(nodeFS, file, 's1', KEY, prompt)).toMatchObject({ ok: false, error: { kind: 'io' } });
  });
});

describe('appendMeta and the batch meta', () => {
  const codex = { sessionID: 's1', agent: 'codex', model: 'gpt-5.6-sol' } as const;
  const claimedMeta = async (): Promise<unknown> => {
    const claimed = await claim(nodeFS, dataDir, 's1', KEY, at(1000));
    return claimed.ok ? claimed.value?.meta : claimed;
  };

  it('writes one meta line to the spool of the session it names', async () => {
    expect(await appendMeta(nodeFS, dataDir, KEY, codex)).toEqual(ok(undefined));
    expect(readSpool(`${SESSION}s1.jsonl`)).toBe(`${JSON.stringify({ kind: 'meta', sessionID: 's1', agent: 'codex', model: 'gpt-5.6-sol' })}\n`);
  });

  it('claims the meta apart from the events, keeping the bytes of every line', async () => {
    await appendEvent(nodeFS, dataDir, 's1', KEY, prompt);
    await appendMeta(nodeFS, dataDir, KEY, codex);
    const claimed = await claim(nodeFS, dataDir, 's1', KEY, at(1000));
    expect(claimed).toEqual(ok({ batchID: 's1-1000', events: [prompt], meta: codex, bytes: Buffer.byteLength(readSpool(`${FLUSHING}s1-1000.jsonl`)) }));
  });

  it('takes the session and agent of the last meta line and its last known model', async () => {
    await appendMeta(nodeFS, dataDir, KEY, { sessionID: 's1', agent: 'claude-code', model: 'opus' });
    await appendMeta(nodeFS, dataDir, KEY, { sessionID: 's1', agent: 'codex', model: null });
    expect(await claimedMeta()).toEqual({ sessionID: 's1', agent: 'codex', model: 'opus' });
  });

  it('lets a later model replace an earlier one', async () => {
    await appendMeta(nodeFS, dataDir, KEY, { ...codex, model: 'a' });
    await appendMeta(nodeFS, dataDir, KEY, { ...codex, model: 'b' });
    expect(await claimedMeta()).toEqual({ ...codex, model: 'b' });
  });

  it('reads a meta line without a model as no model', async () => {
    writeSpool(`${SESSION}s1.jsonl`, [JSON.stringify({ kind: 'meta', sessionID: 's1', agent: 'claude-code' })]);
    expect(await claimedMeta()).toEqual({ sessionID: 's1', agent: 'claude-code', model: null });
  });

  it('has no meta for a spool written before meta lines existed', async () => {
    await appendEvent(nodeFS, dataDir, 's1', KEY, prompt);
    expect(await claimedMeta()).toBeNull();
  });

  it('skips meta lines that are malformed', async () => {
    writeSpool(`${SESSION}s1.jsonl`, [
      JSON.stringify(codex),
      JSON.stringify({ kind: 'meta', agent: 'codex', model: 'm' }),
      JSON.stringify({ kind: 'meta', sessionID: 7, agent: 'codex', model: 'm' }),
      JSON.stringify({ kind: 'meta', sessionID: 's2', agent: 'gemini', model: 'm' }),
      JSON.stringify({ kind: 'meta', sessionID: 's2', model: 'm' }),
      JSON.stringify({ kind: 'meta', sessionID: 's2', agent: 'codex', model: 5 }),
      JSON.stringify(prompt),
    ]);
    const claimed = await claim(nodeFS, dataDir, 's1', KEY, at(1000));
    expect(claimed.ok ? [claimed.value?.events, claimed.value?.meta] : claimed).toEqual([[prompt], null]);
  });

  it('keeps the batch meta of a restored batch for the next claim by another session', async () => {
    await appendEvent(nodeFS, dataDir, 's1', KEY, prompt);
    await appendMeta(nodeFS, dataDir, KEY, codex);
    const first = await claim(nodeFS, dataDir, 's1', KEY, at(1000));
    const bytes = first.ok ? (first.value?.bytes ?? 0) : 0;
    await restore(nodeFS, dataDir, 's1-1000', KEY, { sessionID: 's1', bytes });
    const again = await claim(nodeFS, dataDir, 's2', KEY, at(2000));
    expect(again).toEqual(ok({ batchID: 's1-1000', events: [prompt], meta: codex, bytes }));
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
    expect(await claim(nodeFS, dataDir, 's1', KEY, at(1000))).toEqual(ok(null));
  });

  it('renames the session spool to flushing-<batchID> and returns its events', async () => {
    await appendEvent(nodeFS, dataDir, 's1', KEY, prompt);
    await appendEvent(nodeFS, dataDir, 's1', KEY, edit);
    expect(await claim(nodeFS, dataDir, 's1', KEY, at(1000))).toEqual(ok(batch('s1-1000', [prompt, edit])));
    expect(spoolFiles()).toEqual([`${FLUSHING}s1-1000.jsonl`]);
    expect(Math.round(statSync(join(dataDir, 'spool', `${FLUSHING}s1-1000.jsonl`)).mtimeMs)).toBe(1000);
  });

  it('spools and claims a session whose ID is not filename-safe', async () => {
    await appendEvent(nodeFS, dataDir, '../evil', KEY, prompt);
    const claimed = await claim(nodeFS, dataDir, '../evil', KEY, at(7));
    expect(claimed).toEqual(ok(batch(batchIDOf('../evil', 7), [prompt])));
    expect(existsSync(join(dataDir, 'evil.jsonl'))).toBe(false);
    expect(existsSync(join(dataDir, `${SESSION}..`))).toBe(false);
  });

  it('gives the events to only one of two concurrent claims', async () => {
    await appendEvent(nodeFS, dataDir, 's1', KEY, prompt);
    const first = claim(nodeFS, dataDir, 's1', KEY, at(1000));
    const second = claim(nodeFS, dataDir, 's1', KEY, at(1001));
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
    const bytes = statSync(join(dataDir, 'spool', `${SESSION}s1.jsonl`)).size;
    expect(await claim(nodeFS, dataDir, 's1', KEY, at(1))).toEqual(
      ok({
        batchID: 's1-1',
        events: [{ kind: 'command', command: 'pnpm test' }, { kind: 'tool', name: 'Read' }, { kind: 'last', text: 'done' }, edit, prompt],
        meta: null,
        bytes,
      }),
    );
  });

  it('reads checkout lines back, on a branch or detached, and skips malformed ones', async () => {
    writeSpool(`${SESSION}s1.jsonl`, [
      JSON.stringify({ kind: 'checkout', branch: 'main', sha: '197a41e' }),
      JSON.stringify({ kind: 'checkout', branch: null, sha: 'abcdef0' }),
      JSON.stringify({ kind: 'checkout', sha: 'abcdef0' }),
      JSON.stringify({ kind: 'checkout', branch: 3, sha: 'abcdef0' }),
      JSON.stringify({ kind: 'checkout', branch: 'main' }),
      JSON.stringify({ kind: 'checkout', branch: 'main', sha: 7 }),
      JSON.stringify({ kind: 'checkout', branch: 'main', sha: 'not a sha' }),
      JSON.stringify({ kind: 'checkout', branch: 'main', sha: ['abcdef0'] }),
    ]);
    expect(await claim(nodeFS, dataDir, 's1', KEY, at(1))).toMatchObject(
      ok({
        events: [
          { kind: 'checkout', branch: 'main', sha: '197a41e' },
          { kind: 'checkout', branch: null, sha: 'abcdef0' },
        ],
      }),
    );
  });

  it('takes the session spool before a restored batch, which keeps its batch ID', async () => {
    await appendEvent(nodeFS, dataDir, 's1', KEY, prompt);
    await claim(nodeFS, dataDir, 's1', KEY, at(1000));
    expect(await restore(nodeFS, dataDir, 's1-1000', KEY, rescue([prompt]))).toEqual(ok(undefined));
    expect(spoolFiles()).toEqual([`${PENDING}s1-1000.jsonl`]);
    await appendEvent(nodeFS, dataDir, 's2', KEY, edit);
    expect(await claim(nodeFS, dataDir, 's2', KEY, at(2000))).toEqual(ok(batch('s2-2000', [edit])));
    expect(await claim(nodeFS, dataDir, 's2', KEY, at(3000))).toEqual(ok(batch('s1-1000', [prompt])));
  });

  it('reclaims the batch of a flush that crashed, keeping its batch ID, and leaves a live one alone', async () => {
    writeSpool(`${FLUSHING}dead-1.jsonl`, [JSON.stringify(prompt)]);
    writeSpool(`${FLUSHING}live-2.jsonl`, [JSON.stringify(edit)]);
    writeSpool('flushing-0000000000000000-other-3.jsonl', [JSON.stringify(edit)]);
    ageFile(`${FLUSHING}dead-1.jsonl`, 0);
    ageFile(`${FLUSHING}live-2.jsonl`, 1);
    ageFile('flushing-0000000000000000-other-3.jsonl', 0);
    const now = STALE_FLUSH_MS + 1;
    expect(await claim(nodeFS, dataDir, 's9', KEY, at(now))).toEqual(ok(batch('dead-1', [prompt])));
    expect(Math.round(statSync(join(dataDir, 'spool', `${FLUSHING}dead-1.jsonl`)).mtimeMs)).toBe(now);
    expect(await claim(nodeFS, dataDir, 's9', KEY, at(now))).toEqual(ok(null));
    expect(spoolFiles()).toEqual(['flushing-0000000000000000-other-3.jsonl', `${FLUSHING}dead-1.jsonl`, `${FLUSHING}live-2.jsonl`]);
  });

  it('counts a flush as crashed only after more than STALE_FLUSH_MS', async () => {
    expect(STALE_FLUSH_MS).toBe(300_000);
    writeSpool(`${FLUSHING}edge-1.jsonl`, [JSON.stringify(prompt)]);
    ageFile(`${FLUSHING}edge-1.jsonl`, 0);
    expect(await claim(nodeFS, dataDir, 's9', KEY, at(STALE_FLUSH_MS))).toEqual(ok(null));
    expect(await claim(nodeFS, dataDir, 's9', KEY, at(STALE_FLUSH_MS + 1))).toEqual(ok(batch('edge-1', [prompt])));
  });

  it('takes restored batches before the batches of crashed flushes', async () => {
    writeSpool(`${PENDING}b-5.jsonl`, [JSON.stringify(edit)]);
    writeSpool(`${FLUSHING}a-3.jsonl`, [JSON.stringify(prompt)]);
    ageFile(`${FLUSHING}a-3.jsonl`, 0);
    const now = at(STALE_FLUSH_MS + 1);
    expect(await claim(nodeFS, dataDir, 's9', KEY, now)).toEqual(ok(batch('b-5', [edit])));
    expect(spoolFiles()).toEqual([`${FLUSHING}a-3.jsonl`, `${FLUSHING}b-5.jsonl`]);
    expect(await claim(nodeFS, dataDir, 's9', KEY, now)).toEqual(ok(batch('a-3', [prompt])));
  });

  it('takes the spool of an idle session of the same project last, under a new batch ID', async () => {
    writeSpool(`${PENDING}p-9.jsonl`, [JSON.stringify(edit)]);
    await appendEvent(nodeFS, dataDir, 's2', KEY, prompt);
    await appendEvent(nodeFS, dataDir, 's3', 'o/other', prompt);
    ageFile(`${SESSION}s2.jsonl`, 0);
    ageFile('session-9a638de5d6060530-s3.jsonl', 0);
    const now = STALE_FLUSH_MS + 1;
    expect(await claim(nodeFS, dataDir, 's1', KEY, at(now))).toEqual(ok(batch('p-9', [edit])));
    expect(await claim(nodeFS, dataDir, 's1', KEY, at(now))).toEqual(ok(batch(`s2-${now}`, [prompt])));
    expect(await claim(nodeFS, dataDir, 's1', KEY, at(now))).toEqual(ok(null));
    expect(spoolFiles()).toEqual([`${FLUSHING}p-9.jsonl`, `${FLUSHING}s2-${now}.jsonl`, 'session-9a638de5d6060530-s3.jsonl']);
  });

  it('leaves the spool of a session that wrote within STALE_FLUSH_MS', async () => {
    await appendEvent(nodeFS, dataDir, 's2', KEY, prompt);
    ageFile(`${SESSION}s2.jsonl`, 0);
    expect(await claim(nodeFS, dataDir, 's1', KEY, at(STALE_FLUSH_MS))).toEqual(ok(null));
    expect(spoolFiles()).toEqual([`${SESSION}s2.jsonl`]);
    expect(await claim(nodeFS, dataDir, 's1', KEY, at(STALE_FLUSH_MS + 1))).toEqual(ok(batch(`s2-${STALE_FLUSH_MS + 1}`, [prompt])));
  });

  it('takes crashed batches oldest first by claim time', async () => {
    writeSpool(`${FLUSHING}a-5.jsonl`, [JSON.stringify(edit)]);
    writeSpool(`${FLUSHING}b-3.jsonl`, [JSON.stringify(prompt)]);
    ageFile(`${FLUSHING}a-5.jsonl`, 0);
    ageFile(`${FLUSHING}b-3.jsonl`, 0);
    expect(await claim(nodeFS, dataDir, 's9', KEY, at(STALE_FLUSH_MS + 1))).toEqual(ok(batch('b-3', [prompt])));
  });

  it('skips a listed spool file it cannot stat', async () => {
    mkdirSync(join(dataDir, 'spool'), { recursive: true });
    symlinkSync(join(dataDir, 'nowhere'), join(dataDir, 'spool', `${SESSION}ghost.jsonl`));
    symlinkSync(join(dataDir, 'nowhere'), join(dataDir, 'spool', `${FLUSHING}ghost-1.jsonl`));
    expect(await claim(nodeFS, dataDir, 's9', KEY, at(10 * STALE_FLUSH_MS))).toEqual(ok(null));
  });

  it('gives each of two concurrent claims its own idle session spool', async () => {
    await appendEvent(nodeFS, dataDir, 'a', KEY, prompt);
    await appendEvent(nodeFS, dataDir, 'b', KEY, edit);
    ageFile(`${SESSION}a.jsonl`, 0);
    ageFile(`${SESSION}b.jsonl`, 0);
    const now = at(STALE_FLUSH_MS + 1);
    const first = claim(nodeFS, dataDir, 's9', KEY, now);
    const second = claim(nodeFS, dataDir, 's9', KEY, now);
    const events = [await first, await second].map((result) => (result.ok ? result.value?.events[0]?.kind : 'error'));
    expect(events.sort((x, y) => String(x).localeCompare(String(y)))).toEqual(['edit', 'prompt']);
  });

  it('takes the oldest idle session spool first', async () => {
    await appendEvent(nodeFS, dataDir, 'b', KEY, prompt);
    await appendEvent(nodeFS, dataDir, 'a', KEY, edit);
    ageFile(`${SESSION}a.jsonl`, 20);
    ageFile(`${SESSION}b.jsonl`, 10);
    const now = at(STALE_FLUSH_MS + 100);
    expect(await claim(nodeFS, dataDir, 's1', KEY, now)).toMatchObject(ok({ events: [prompt] }));
    expect(await claim(nodeFS, dataDir, 's1', KEY, now)).toMatchObject(ok({ events: [edit] }));
  });

  it('does not take a just-claimed batch for a crashed one', async () => {
    await appendEvent(nodeFS, dataDir, 's1', KEY, prompt);
    const later = Date.now() + 10 * STALE_FLUSH_MS;
    expect(await claim(nodeFS, dataDir, 's1', KEY, at(later))).toEqual(ok(batch(`s1-${later}`, [prompt])));
    expect(await claim(nodeFS, dataDir, 's2', KEY, at(later))).toEqual(ok(null));
  });

  it('claims a restored batch only for its own project', async () => {
    await appendEvent(nodeFS, dataDir, 's1', KEY, prompt);
    await claim(nodeFS, dataDir, 's1', KEY, at(1000));
    await restore(nodeFS, dataDir, 's1-1000', KEY, rescue([prompt]));
    expect(await claim(nodeFS, dataDir, 's2', 'o/other', at(2000))).toEqual(ok(null));
    expect(spoolFiles()).toEqual([`${PENDING}s1-1000.jsonl`]);
    expect(await claim(nodeFS, dataDir, 's2', KEY, at(2000))).toEqual(ok(batch('s1-1000', [prompt])));
  });

  it('takes the oldest restored batch first by its claim time', async () => {
    writeSpool(`${PENDING}a-10.jsonl`, [JSON.stringify(edit)]);
    writeSpool(`${PENDING}b-5.jsonl`, [JSON.stringify(prompt)]);
    writeSpool(`${PENDING}c-7.jsonl`, [JSON.stringify(prompt)]);
    writeSpool('flushing-z-1.jsonl', [JSON.stringify(prompt)]);
    writeSpool(`${PENDING}ignored.txt`, [JSON.stringify(prompt)]);
    expect(await claim(nodeFS, dataDir, 's9', KEY, at(1))).toEqual(ok(batch('b-5', [prompt])));
    expect(await claim(nodeFS, dataDir, 's9', KEY, at(1))).toEqual(ok(batch('c-7', [prompt])));
    expect(await claim(nodeFS, dataDir, 's9', KEY, at(1))).toEqual(ok(batch('a-10', [edit])));
    expect(await claim(nodeFS, dataDir, 's9', KEY, at(1))).toEqual(ok(null));
  });

  it('reads the claim time from the last dash of the batch ID, and none as 0', async () => {
    writeSpool(`${PENDING}a-1-10.jsonl`, [JSON.stringify(edit)]);
    writeSpool(`${PENDING}b-5.jsonl`, [JSON.stringify(prompt)]);
    writeSpool(`${PENDING}c-1.jsonl`, [JSON.stringify(prompt)]);
    writeSpool(`${PENDING}nostamp.jsonl`, [JSON.stringify(edit)]);
    const order = [];
    for (let i = 0; i < 4; i++) {
      const claimed = await claim(nodeFS, dataDir, 's9', KEY, at(1));
      order.push(claimed.ok ? claimed.value?.batchID : 'error');
    }
    expect(order).toEqual(['nostamp', 'c-1', 'b-5', 'a-1-10']);
  });

  it('moves on to the next restored batch when another flush took the oldest', async () => {
    writeSpool(`${PENDING}a-1.jsonl`, [JSON.stringify(prompt)]);
    writeSpool(`${PENDING}b-2.jsonl`, [JSON.stringify(edit)]);
    const first = claim(nodeFS, dataDir, 's9', KEY, at(1));
    const second = claim(nodeFS, dataDir, 's9', KEY, at(1));
    const ids = [await first, await second].map((result) => (result.ok ? result.value?.batchID : 'error'));
    expect(ids.sort((a, b) => String(a).localeCompare(String(b)))).toEqual(['a-1', 'b-2']);
  });

  it('fails as a value when the claim rename fails for a reason other than a missing file', async () => {
    await appendEvent(nodeFS, dataDir, 's1', KEY, prompt);
    mkdirSync(join(dataDir, 'spool', `${FLUSHING}s1-1.jsonl`, 'child'), { recursive: true });
    expect(await claim(nodeFS, dataDir, 's1', KEY, at(1))).toEqual(err({ kind: 'io', code: expect.any(String) }));
    expect(existsSync(join(dataDir, 'spool', `${SESSION}s1.jsonl`))).toBe(true);
  });

  it.runIf(isPOSIX)('fails as a value when the spool dir cannot be listed', async () => {
    writeSpool(`${PENDING}a-1.jsonl`, [JSON.stringify(prompt)]);
    chmodSync(join(dataDir, 'spool'), 0o300);
    try {
      expect(await claim(nodeFS, dataDir, 's9', KEY, at(1))).toEqual(err({ kind: 'io', code: 'EACCES' }));
    } finally {
      chmodSync(join(dataDir, 'spool'), 0o700);
    }
  });

  it('fails as a value when the spool path is a file', async () => {
    writeFileSync(join(dataDir, 'spool'), '');
    expect(await claim(nodeFS, dataDir, 's1', KEY, at(1))).toMatchObject({ ok: false, error: { kind: 'io' } });
  });

  it('puts a batch it could not read back as pending', async () => {
    mkdirSync(join(dataDir, 'spool', `${SESSION}s1.jsonl`), { recursive: true });
    expect(await claim(nodeFS, dataDir, 's1', KEY, at(4))).toMatchObject({ ok: false, error: { kind: 'io' } });
    expect(spoolFiles()).toEqual([`${PENDING}s1-4.jsonl`]);
  });
});

describe('a claim that meets a file error', () => {
  it('moves on when another flush finished the batch before it was read', async () => {
    writeSpool(`${PENDING}a-1.jsonl`, [JSON.stringify(prompt)]);
    const read: typeof nodeFS.read = async (path) => {
      rmSync(path);
      return nodeFS.read(path);
    };
    expect(await claim({ ...nodeFS, read }, dataDir, 's1', KEY, at(9))).toEqual(ok(null));
    expect(spoolFiles()).toEqual([]);
  });

  const unreadable = (part: string): typeof nodeFS => ({
    ...nodeFS,
    read: async (path) => (path.includes(part) ? Promise.reject(Object.assign(new Error('EACCES'), { code: 'EACCES' })) : nodeFS.read(path)),
  });

  it('takes the next batch instead, whichever source the error is in', async () => {
    writeSpool(`${PENDING}a-1.jsonl`, [JSON.stringify(prompt)]);
    writeSpool(`${PENDING}b-2.jsonl`, [JSON.stringify(edit)]);
    expect(await claim(unreadable('a-1'), dataDir, 's1', KEY, at(9))).toEqual(ok(batch('b-2', [edit])));
    rmSync(join(dataDir, 'spool', `${FLUSHING}b-2.jsonl`));
    await appendEvent(nodeFS, dataDir, 's1', KEY, prompt);
    writeSpool(`${REFUSED}c-3.jsonl`, [JSON.stringify(edit)]);
    ageFile(`${REFUSED}c-3.jsonl`, 0);
    const fs = {
      ...unreadable('a-1'),
      createExclusive: async (path: string) => (path.includes('session-') ? Promise.reject(Object.assign(new Error('EACCES'), { code: 'EACCES' })) : nodeFS.createExclusive?.(path)),
    };
    expect(await claim(fs, dataDir, 's1', KEY, at(REFUSED_RETRY_MS + 1))).toEqual(ok(batch('c-3', [edit])));
  });

  it('answers the first error once nothing else is left', async () => {
    writeSpool(`${PENDING}a-1.jsonl`, [JSON.stringify(prompt)]);
    writeSpool(`${SESSION}s2.jsonl`, [JSON.stringify(edit)]);
    ageFile(`${SESSION}s2.jsonl`, 0);
    const rename: typeof nodeFS.rename = async (from, to) => (from.includes(`${SESSION}s2`) ? Promise.reject(Object.assign(new Error('EROFS'), { code: 'EROFS' })) : nodeFS.rename(from, to));
    expect(await claim({ ...unreadable('a-1'), rename }, dataDir, 's1', KEY, at(STALE_FLUSH_MS + 1))).toEqual(err({ kind: 'io', code: 'EACCES' }));
  });
});

describe('a record set aside', () => {
  const refuse = async (batchID: string, now: number): Promise<void> => {
    writeSpool(`${PENDING}${batchID}.jsonl`, [JSON.stringify(prompt)]);
    await claim(nodeFS, dataDir, 's1', KEY, at(now));
    expect(await setAside(nodeFS, dataDir, batchID, KEY, rescue([prompt]))).toEqual(ok(undefined));
  };

  it('leaves the queue under its batch ID, and the lines added meanwhile go to the session spool', async () => {
    writeSpool(`${FLUSHING}a-1.jsonl`, [JSON.stringify(prompt), JSON.stringify(edit)]);
    expect(await setAside(nodeFS, dataDir, 'a-1', KEY, rescue([prompt]))).toEqual(ok(undefined));
    expect(readSpool(`${REFUSED}a-1.jsonl`)).toBe(lines([prompt]));
    expect(readSpool(`${SESSION}s1.jsonl`)).toBe(lines([edit]));
    expect(spoolFiles()).toEqual([`${REFUSED}a-1.jsonl`, `${SESSION}s1.jsonl`]);
  });

  it('is claimed again only after REFUSED_RETRY_MS, a day', async () => {
    await refuse('a-1', 1000);
    expect(REFUSED_RETRY_MS).toBe(86_400_000);
    expect(await claim(nodeFS, dataDir, 's1', KEY, at(1000 + REFUSED_RETRY_MS))).toEqual(ok(null));
    expect(await claim(nodeFS, dataDir, 's1', KEY, at(1001 + REFUSED_RETRY_MS))).toEqual(ok(batch('a-1', [prompt])));
  });

  it('comes after everything that waits, the one refused first ahead of the others', async () => {
    await refuse('a-9', 1000);
    await refuse('b-1', 2000);
    writeSpool(`${SESSION}s2.jsonl`, [JSON.stringify(edit)]);
    ageFile(`${SESSION}s2.jsonl`, 0);
    const now = 2001 + REFUSED_RETRY_MS;
    const claimed = [await claim(nodeFS, dataDir, 's1', KEY, at(now)), await claim(nodeFS, dataDir, 's1', KEY, at(now)), await claim(nodeFS, dataDir, 's1', KEY, at(now))];
    expect(claimed).toEqual([ok(batch(`s2-${now}`, [edit])), ok(batch('a-9', [prompt])), ok(batch('b-1', [prompt]))]);
  });

  it('is counted for its own project', async () => {
    expect(await asideCount(nodeFS, dataDir, KEY)).toBe(0);
    await refuse('a-1', 1000);
    await refuse('b-2', 1000);
    expect(await asideCount(nodeFS, dataDir, KEY)).toBe(2);
    expect(await asideCount(nodeFS, dataDir, 'o/other')).toBe(0);
  });

  it('is not mistaken for a session whose ID starts like the stage', async () => {
    await appendEvent(nodeFS, dataDir, 'refused-x', KEY, prompt);
    expect(spoolFiles()).toEqual([`${SESSION}refused-x.jsonl`]);
  });
});

// A rename that started on a file another rename already moved still succeeds on Windows (#55).
describe('claim where a rename is no lock', () => {
  const DIR = '/data';
  // Spooled at 0; from then on the clock reads the claims' now, so a lock a claim creates is as old as the claim.
  const spooled = async (sessions: readonly string[], claimAt: number) => {
    let time = 0;
    const windows = windowsLikeFS(() => time);
    for (const session of sessions) await appendEvent(windows.fs, DIR, session, KEY, session === 'b' ? edit : prompt);
    time = claimAt;
    return windows;
  };
  const kinds = (results: readonly Awaited<ReturnType<typeof claim>>[]): readonly unknown[] => results.map((result) => (result.ok ? (result.value?.events[0]?.kind ?? null) : 'error'));

  it('gives the own session spool to only one of two concurrent claims', async () => {
    const { fs } = await spooled(['s1'], 1000);
    const first = claim(fs, DIR, 's1', KEY, at(1000));
    const second = claim(fs, DIR, 's1', KEY, at(1001));
    expect(kinds([await first, await second])).toEqual(['prompt', null]);
  });

  it('gives each of two concurrent claims its own idle session spool', async () => {
    const windows = await spooled(['a', 'b'], STALE_FLUSH_MS + 1);
    const now = at(STALE_FLUSH_MS + 1);
    const first = claim(windows.fs, DIR, 's9', KEY, now);
    const second = claim(windows.fs, DIR, 's9', KEY, now);
    expect(kinds([await first, await second]).toSorted((x, y) => String(x).localeCompare(String(y)))).toEqual(['edit', 'prompt']);
    // The loser found the winner's lock busy, not stale: each lock is removed once, by its holder.
    expect(windows.removed().toSorted()).toEqual(['a', 'b', 's9'].map((session) => `${DIR}/spool/${SESSION}${session}.jsonl.lock`));
  });

  it('leaves no lock behind once both claims are done', async () => {
    const windows = await spooled(['s1'], 1000);
    const first = claim(windows.fs, DIR, 's1', KEY, at(1000));
    const second = claim(windows.fs, DIR, 's1', KEY, at(1001));
    await first;
    await second;
    expect(windows.names()).toEqual([`${DIR}/spool/${FLUSHING}s1-1000.jsonl`]);
  });

  it('claims by rename alone on a platform without createExclusive', async () => {
    const { fs } = await spooled(['s1'], 1000);
    const { createExclusive: _none, ...renameOnly } = fs;
    expect(await claim(renameOnly, DIR, 's1', KEY, at(1000))).toEqual(ok(batch('s1-1000', [prompt])));
    expect(await claim(renameOnly, DIR, 's1', KEY, at(1001))).toEqual(ok(null));
  });
});

// A pending delete clears in moments; an EPERM on a spool that has waited longer than STALE_FLUSH_MS is a real refusal (#67).
describe('the claim lock refused with EPERM', () => {
  const DIR = '/data';
  const refusing = async (code: string, spooledAt: number) => {
    const windows = windowsLikeFS(() => spooledAt);
    await appendEvent(windows.fs, DIR, 's1', KEY, prompt);
    const refuse = async (): Promise<never> => Promise.reject(Object.assign(new Error(`${code}: createExclusive`), { code }));
    return { ...windows, fs: { ...windows.fs, createExclusive: refuse } };
  };

  it('fails the claim once the spool has waited longer than STALE_FLUSH_MS, and leaves the spool', async () => {
    const { fs, names } = await refusing('EPERM', 0);
    expect(await claim(fs, DIR, 's1', KEY, at(STALE_FLUSH_MS + 1))).toEqual(err({ kind: 'io', code: 'EPERM' }));
    expect(names()).toEqual([`${DIR}/spool/${SESSION}s1.jsonl`]);
  });

  it('reads it as busy while the spool is no older than STALE_FLUSH_MS', async () => {
    const { fs } = await refusing('EPERM', 1000);
    expect(await claim(fs, DIR, 's1', KEY, at(1000 + STALE_FLUSH_MS))).toEqual(ok(null));
  });

  it('reads it as busy when the age of the spool is not known', async () => {
    const { fs } = await refusing('EPERM', 0);
    const stat = async (): Promise<never> => Promise.reject(Object.assign(new Error('EPERM'), { code: 'EPERM' }));
    expect(await claim({ ...fs, stat }, DIR, 's1', KEY, at(STALE_FLUSH_MS + 1))).toEqual(ok(null));
  });

  it('reads EBUSY as busy however old the spool is', async () => {
    const { fs } = await refusing('EBUSY', 0);
    expect(await claim(fs, DIR, 's1', KEY, at(10 * STALE_FLUSH_MS))).toEqual(ok(null));
  });
});

describe('the claim lock', () => {
  const LOCK = `${SESSION}s1.jsonl.lock`;
  const lockAt = (mtimeMS: number): void => {
    writeSpool(LOCK, []);
    ageFile(LOCK, mtimeMS);
  };

  it('leaves no lock when there was nothing to claim', async () => {
    mkdirSync(join(dataDir, 'spool'));
    expect(await claim(nodeFS, dataDir, 's1', KEY, at(1000))).toEqual(ok(null));
    expect(spoolFiles()).toEqual([]);
  });

  it('leaves no lock when the rename fails', async () => {
    await appendEvent(nodeFS, dataDir, 's1', KEY, prompt);
    mkdirSync(join(dataDir, 'spool', `${FLUSHING}s1-1.jsonl`, 'child'), { recursive: true });
    expect(await claim(nodeFS, dataDir, 's1', KEY, at(1))).toMatchObject({ ok: false, error: { kind: 'io' } });
    expect(spoolFiles()).toEqual([`${FLUSHING}s1-1.jsonl`, `${SESSION}s1.jsonl`]);
  });

  it('leaves a spool another claim holds the lock of, and takes nothing', async () => {
    await appendEvent(nodeFS, dataDir, 's1', KEY, prompt);
    lockAt(1000);
    expect(await claim(nodeFS, dataDir, 's1', KEY, at(1010))).toEqual(ok(null));
    expect(spoolFiles()).toEqual([`${SESSION}s1.jsonl`, LOCK]);
  });

  it('breaks the lock of a claim that crashed, and claims the spool the next time', async () => {
    await appendEvent(nodeFS, dataDir, 's1', KEY, prompt);
    lockAt(1000);
    const later = 1000 + STALE_FLUSH_MS + 1;
    expect(await claim(nodeFS, dataDir, 's1', KEY, at(later))).toEqual(ok(null));
    expect(spoolFiles()).toEqual([`${SESSION}s1.jsonl`]);
    expect(await claim(nodeFS, dataDir, 's1', KEY, at(later))).toEqual(ok(batch(`s1-${later}`, [prompt])));
  });

  it('keeps a lock exactly STALE_FLUSH_MS old', async () => {
    await appendEvent(nodeFS, dataDir, 's1', KEY, prompt);
    lockAt(1000);
    expect(await claim(nodeFS, dataDir, 's1', KEY, at(1000 + STALE_FLUSH_MS))).toEqual(ok(null));
    expect(spoolFiles()).toEqual([`${SESSION}s1.jsonl`, LOCK]);
  });

  it('fails as a value when the lock cannot be created, and leaves the spool', async () => {
    await appendEvent(nodeFS, dataDir, 's1', KEY, prompt);
    expect(await claim(failingFS('createExclusive', 'EACCES'), dataDir, 's1', KEY, at(1))).toEqual(err({ kind: 'io', code: 'EACCES' }));
    expect(spoolFiles()).toEqual([`${SESSION}s1.jsonl`]);
  });

  it('creates the lock owner-only next to the spool it guards', async () => {
    await appendEvent(nodeFS, dataDir, 's1', KEY, prompt);
    const createExclusive = vi.fn<NonNullable<typeof nodeFS.createExclusive>>(async () => undefined);
    await claim({ ...nodeFS, createExclusive }, dataDir, 's1', KEY, at(1));
    // The spool joins with '/', which Windows reads as a backslash too.
    expect(createExclusive.mock.calls.map(([path, options]) => [normalize(path), options])).toEqual([[join(dataDir, 'spool', LOCK), { mode: 0o600 }]]);
  });

  it('removes the lock before it reads the batch', async () => {
    await appendEvent(nodeFS, dataDir, 's1', KEY, prompt);
    const { fs, settled } = recordingFS(new Set(['remove']));
    expect(await claim(fs, dataDir, 's1', KEY, at(1))).toEqual(ok(batch('s1-1', [prompt])));
    expect(settled().indexOf('remove')).toBeGreaterThan(settled().indexOf('rename'));
    expect(settled().indexOf('remove')).toBeLessThan(settled().indexOf('read'));
  });

  it('removes the lock only once the rename is done', async () => {
    await appendEvent(nodeFS, dataDir, 's1', KEY, prompt);
    const { fs, settled } = recordingFS(new Set(['rename']));
    await claim(fs, dataDir, 's1', KEY, at(1));
    expect(settled().indexOf('remove')).toBeGreaterThan(settled().indexOf('rename'));
  });

  it('has removed a stale lock by the time it answers', async () => {
    await appendEvent(nodeFS, dataDir, 's1', KEY, prompt);
    lockAt(1000);
    const { fs, settled } = recordingFS(new Set(['remove']));
    expect(await claim(fs, dataDir, 's1', KEY, at(1000 + STALE_FLUSH_MS + 1))).toEqual(ok(null));
    expect(settled()).toContain('remove');
  });

  // Windows answers EPERM for a create of a lock whose delete is still pending, and EBUSY while another process holds it.
  it.each(['EPERM', 'EBUSY'])('reads %s from the lock create as busy: takes nothing, leaves the spool', async (code) => {
    await appendEvent(nodeFS, dataDir, 's1', KEY, prompt);
    expect(await claim(failingFS('createExclusive', code), dataDir, 's1', KEY, at(1))).toEqual(ok(null));
    expect(spoolFiles()).toEqual([`${SESSION}s1.jsonl`]);
  });

  it('takes nothing where the lock has no directory to go in', async () => {
    expect(await claim(failingFS('createExclusive', 'ENOENT'), dataDir, 's1', KEY, at(1))).toEqual(ok(null));
  });
});

describe('restore and discard', () => {
  it('discard fails as a value when the file cannot be removed', async () => {
    expect(await discard(failingFS('remove', 'EACCES'), dataDir, 's1-1', KEY, rescue([]))).toEqual(err({ kind: 'io', code: 'EACCES' }));
  });

  it('restore is a no-op for a batch that is gone', async () => {
    expect(await restore(nodeFS, dataDir, 'missing-1', KEY, rescue([]))).toEqual(ok(undefined));
    expect(spoolFiles()).toEqual([]);
  });

  it('restore fails as a value on other errors', async () => {
    writeSpool(`${FLUSHING}s1-1.jsonl`, [JSON.stringify(prompt)]);
    mkdirSync(join(dataDir, 'spool', `${PENDING}s1-1.jsonl`, 'child'), { recursive: true });
    expect(await restore(nodeFS, dataDir, 's1-1', KEY, rescue([prompt]))).toMatchObject({ ok: false, error: { kind: 'io' } });
  });

  it('discard deletes the flushing file and tolerates a missing one', async () => {
    await appendEvent(nodeFS, dataDir, 's1', KEY, prompt);
    await claim(nodeFS, dataDir, 's1', KEY, at(1));
    expect(await discard(nodeFS, dataDir, 's1-1', KEY, rescue([prompt]))).toEqual(ok(undefined));
    expect(spoolFiles()).toEqual([]);
    expect(await discard(nodeFS, dataDir, 's1-1', KEY, rescue([prompt]))).toEqual(ok(undefined));
    expect(spoolFiles()).toEqual([]);
  });

  it('discard moves lines appended after the claim to the session spool, once', async () => {
    await appendEvent(nodeFS, dataDir, 's1', KEY, prompt);
    const claimed = await claim(nodeFS, dataDir, 's1', KEY, at(1));
    expect(claimed).toEqual(ok(batch('s1-1', [prompt])));
    appendFileSync(join(dataDir, 'spool', `${FLUSHING}s1-1.jsonl`), lines([edit]));
    expect(await discard(nodeFS, dataDir, 's1-1', KEY, rescue([prompt], 's2'))).toEqual(ok(undefined));
    expect(spoolFiles()).toEqual([`${SESSION}s2.jsonl`]);
    expect(readSpool(`${SESSION}s2.jsonl`)).toBe(lines([edit]));
    expect(await claim(nodeFS, dataDir, 's2', KEY, at(2))).toEqual(ok(batch('s2-2', [edit])));
  });

  it.runIf(isPOSIX)('discard writes the moved lines to a session spool only its owner may read', async () => {
    await appendEvent(nodeFS, dataDir, 's1', KEY, prompt);
    await claim(nodeFS, dataDir, 's1', KEY, at(1));
    appendFileSync(join(dataDir, 'spool', `${FLUSHING}s1-1.jsonl`), lines([edit]));
    await discard(nodeFS, dataDir, 's1-1', KEY, rescue([prompt], 's2'));
    expect(statSync(join(dataDir, 'spool', `${SESSION}s2.jsonl`)).mode & 0o777).toBe(0o600);
  });

  it('discard keeps the batch when the late lines cannot be saved', async () => {
    await appendEvent(nodeFS, dataDir, 's1', KEY, prompt);
    await claim(nodeFS, dataDir, 's1', KEY, at(1));
    appendFileSync(join(dataDir, 'spool', `${FLUSHING}s1-1.jsonl`), lines([edit]));
    mkdirSync(join(dataDir, 'spool', `${SESSION}s1.jsonl`));
    expect(await discard(nodeFS, dataDir, 's1-1', KEY, rescue([prompt]))).toMatchObject({ ok: false, error: { kind: 'io' } });
    expect(readSpool(`${FLUSHING}s1-1.jsonl`)).toBe(lines([prompt, edit]));
  });

  it('restore parks exactly the claimed lines and moves the late ones to the session spool', async () => {
    await appendEvent(nodeFS, dataDir, 's1', KEY, prompt);
    await claim(nodeFS, dataDir, 's1', KEY, at(1));
    appendFileSync(join(dataDir, 'spool', `${FLUSHING}s1-1.jsonl`), lines([edit]));
    expect(await restore(nodeFS, dataDir, 's1-1', KEY, rescue([prompt]))).toEqual(ok(undefined));
    expect(readSpool(`${PENDING}s1-1.jsonl`)).toBe(lines([prompt]));
    expect(readSpool(`${SESSION}s1.jsonl`)).toBe(lines([edit]));
    expect(await claim(nodeFS, dataDir, 's1', KEY, at(2))).toEqual(ok(batch('s1-2', [edit])));
    expect(await claim(nodeFS, dataDir, 's1', KEY, at(3))).toEqual(ok(batch('s1-1', [prompt])));
  });

  it.runIf(isPOSIX)('discard keeps a batch it cannot read', async () => {
    await appendEvent(nodeFS, dataDir, 's1', KEY, prompt);
    await claim(nodeFS, dataDir, 's1', KEY, at(1));
    const file = join(dataDir, 'spool', `${FLUSHING}s1-1.jsonl`);
    chmodSync(file, 0o000);
    try {
      expect(await discard(nodeFS, dataDir, 's1-1', KEY, rescue([prompt]))).toEqual(err({ kind: 'io', code: 'EACCES' }));
      expect(existsSync(file)).toBe(true);
    } finally {
      chmodSync(file, 0o600);
    }
  });

  it.runIf(isPOSIX)('restore keeps the batch in flight when it cannot cut the late lines off', async () => {
    await appendEvent(nodeFS, dataDir, 's1', KEY, prompt);
    await claim(nodeFS, dataDir, 's1', KEY, at(1));
    const file = join(dataDir, 'spool', `${FLUSHING}s1-1.jsonl`);
    appendFileSync(file, lines([edit]));
    chmodSync(file, 0o444);
    try {
      expect(await restore(nodeFS, dataDir, 's1-1', KEY, rescue([prompt]))).toEqual(err({ kind: 'io', code: 'EACCES' }));
      expect(existsSync(file)).toBe(true);
      expect(existsSync(join(dataDir, 'spool', `${PENDING}s1-1.jsonl`))).toBe(false);
    } finally {
      chmodSync(file, 0o600);
    }
  });

  it('restore without late lines leaves no session spool', async () => {
    await appendEvent(nodeFS, dataDir, 's1', KEY, prompt);
    await claim(nodeFS, dataDir, 's1', KEY, at(1));
    expect(await restore(nodeFS, dataDir, 's1-1', KEY, rescue([prompt]))).toEqual(ok(undefined));
    expect(spoolFiles()).toEqual([`${PENDING}s1-1.jsonl`]);
  });

  it('restore keeps the batch in flight when the late lines cannot be saved', async () => {
    await appendEvent(nodeFS, dataDir, 's1', KEY, prompt);
    await claim(nodeFS, dataDir, 's1', KEY, at(1));
    appendFileSync(join(dataDir, 'spool', `${FLUSHING}s1-1.jsonl`), lines([edit]));
    mkdirSync(join(dataDir, 'spool', `${SESSION}s1.jsonl`));
    expect(await restore(nodeFS, dataDir, 's1-1', KEY, rescue([prompt]))).toMatchObject({ ok: false, error: { kind: 'io' } });
    expect(readSpool(`${FLUSHING}s1-1.jsonl`)).toBe(lines([prompt, edit]));
  });

  it('discard fails as a value on other errors', async () => {
    mkdirSync(join(dataDir, 'spool', `${FLUSHING}s1-1.jsonl`, 'child'), { recursive: true });
    expect(await discard(nodeFS, dataDir, 's1-1', KEY, rescue([]))).toMatchObject({ ok: false, error: { kind: 'io' } });
  });
});

describe('createFileThreadCache', () => {
  const BOARD = 'memory';

  it('returns null for an unknown key and when threads.json is missing', async () => {
    expect(await createFileThreadCache(nodeFS, dataDir, BOARD).get('o/r')).toBeNull();
  });

  it('persists refs in threads.json across instances', async () => {
    await createFileThreadCache(nodeFS, dataDir, BOARD).set('o/r', { threadID: 'T1', part: 1 });
    await createFileThreadCache(nodeFS, dataDir, BOARD).set('o/s', { threadID: 'T9', part: 2 });
    const cache = createFileThreadCache(nodeFS, dataDir, BOARD);
    expect(await cache.get('o/r')).toEqual({ threadID: 'T1', part: 1 });
    expect(await cache.get('o/s')).toEqual({ threadID: 'T9', part: 2 });
    expect(JSON.parse(readFileSync(join(dataDir, 'threads.json'), 'utf8'))).toEqual({ 'memory#o/r': { threadID: 'T1', part: 1 }, 'memory#o/s': { threadID: 'T9', part: 2 } });
    expect(readdirSync(dataDir)).toEqual(['threads.json']);
  });

  it('deletes one key and keeps the others', async () => {
    const cache = createFileThreadCache(nodeFS, dataDir, BOARD);
    await cache.set('o/r', { threadID: 'T1', part: 1 });
    await cache.set('o/s', { threadID: 'T2', part: 1 });
    await cache.delete('o/r');
    await cache.delete('o/missing');
    expect(await createFileThreadCache(nodeFS, dataDir, BOARD).get('o/r')).toBeNull();
    expect(JSON.parse(readFileSync(join(dataDir, 'threads.json'), 'utf8'))).toEqual({ 'memory#o/s': { threadID: 'T2', part: 1 } });
  });

  it('keeps the thread of each board apart', async () => {
    const cache = createFileThreadCache(nodeFS, dataDir, BOARD);
    const other = createFileThreadCache(nodeFS, dataDir, 'other');
    await cache.set('o/r', { threadID: 'T1', part: 1 });
    expect(await other.get('o/r')).toBeNull();
    await other.set('o/r', { threadID: 'T2', part: 1 });
    await other.delete('o/r');
    expect([await cache.get('o/r'), await other.get('o/r')]).toEqual([{ threadID: 'T1', part: 1 }, null]);
  });

  it('does not use an entry that names no board, and leaves it to the version that wrote it', async () => {
    writeFileSync(join(dataDir, 'threads.json'), JSON.stringify({ 'o/r': { threadID: 'T0', part: 1 } }));
    const cache = createFileThreadCache(nodeFS, dataDir, BOARD);
    expect(await cache.get('o/r')).toBeNull();
    await cache.set('o/r', { threadID: 'T1', part: 1 });
    expect(JSON.parse(readFileSync(join(dataDir, 'threads.json'), 'utf8'))).toEqual({ 'o/r': { threadID: 'T0', part: 1 }, 'memory#o/r': { threadID: 'T1', part: 1 } });
  });

  it.runIf(isPOSIX)('is written owner-only, also into a data dir others can enter', async () => {
    chmodSync(dataDir, 0o755);
    await createFileThreadCache(nodeFS, dataDir, BOARD).set('o/r', { threadID: 'T1', part: 1 });
    expect(statSync(join(dataDir, 'threads.json')).mode & 0o777).toBe(0o600);
  });

  it('swallows a failed delete', async () => {
    const file = join(dataDir, 'file');
    writeFileSync(file, '');
    await expect(createFileThreadCache(nodeFS, file, BOARD).delete('o/r')).resolves.toBeUndefined();
  });

  it('overwrites the ref of a key', async () => {
    const cache = createFileThreadCache(nodeFS, dataDir, BOARD);
    await cache.set('o/r', { threadID: 'T1', part: 1 });
    await cache.set('o/r', { threadID: 'T2', part: 2 });
    expect(await cache.get('o/r')).toEqual({ threadID: 'T2', part: 2 });
  });

  it('creates the data dir when it is missing', async () => {
    const nested = join(dataDir, 'a', 'b');
    await createFileThreadCache(nodeFS, nested, BOARD).set('o/r', { threadID: 'T1', part: 1 });
    expect(await createFileThreadCache(nodeFS, nested, BOARD).get('o/r')).toEqual({ threadID: 'T1', part: 1 });
  });

  it('reads an unreadable threads.json as empty and replaces it on set', async () => {
    writeFileSync(join(dataDir, 'threads.json'), '{not json');
    const cache = createFileThreadCache(nodeFS, dataDir, BOARD);
    expect(await cache.get('o/r')).toBeNull();
    await cache.set('o/r', { threadID: 'T1', part: 1 });
    expect(await cache.get('o/r')).toEqual({ threadID: 'T1', part: 1 });
  });

  it.each([
    ['an array', []],
    ['null', null],
    ['a string', 'x'],
    ['a number', 5],
  ])('reads %s as empty', async (_name, value) => {
    writeFileSync(join(dataDir, 'threads.json'), JSON.stringify(value));
    expect(await createFileThreadCache(nodeFS, dataDir, BOARD).get('0')).toBeNull();
  });

  it('ignores malformed entries and inherited keys', async () => {
    writeFileSync(
      join(dataDir, 'threads.json'),
      JSON.stringify({
        'memory#ok': { threadID: 'T1', part: 1 },
        'memory#noID': { part: 1 },
        'memory#badID': { threadID: 1, part: 1 },
        'memory#zero': { threadID: 'T', part: 0 },
        'memory#fraction': { threadID: 'T', part: 1.5 },
        'memory#text': { threadID: 'T', part: '2' },
        'memory#list': ['T', 1],
        'memory#str': 'T1',
        'memory#none': null,
      }),
    );
    const cache = createFileThreadCache(nodeFS, dataDir, BOARD);
    expect(await cache.get('ok')).toEqual({ threadID: 'T1', part: 1 });
    for (const key of ['noID', 'badID', 'zero', 'fraction', 'text', 'list', 'str', 'none', 'constructor', 'toString']) expect(await cache.get(key)).toBeNull();
    await cache.set('new', { threadID: 'T2', part: 2 });
    expect(JSON.parse(readFileSync(join(dataDir, 'threads.json'), 'utf8'))).toEqual({ 'memory#ok': { threadID: 'T1', part: 1 }, 'memory#new': { threadID: 'T2', part: 2 } });
  });

  it('swallows a failed write', async () => {
    const file = join(dataDir, 'file');
    writeFileSync(file, '');
    const cache = createFileThreadCache(nodeFS, file, BOARD);
    await expect(cache.set('o/r', { threadID: 'T1', part: 1 })).resolves.toBeUndefined();
    expect(await cache.get('o/r')).toBeNull();
  });
});
