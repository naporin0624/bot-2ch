import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, normalize } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

import type { FlushOutcome } from './flush.ts';
import {
  createFlushLog,
  flushOutcomeOf,
  lastFlushFileOf,
  lastFlushOf,
  readLastFlush,
  reasonOf,
  serializeLastFlush,
  stopReasonOf,
  writeLastFlush,
  withUnspooled,
  type FlushEnd,
  type LastFlush,
  type Unspooled,
} from './last-flush.ts';
import { writeLastFlushSync } from './last-flush-node.ts';
import type { MCPClient, ToolError } from './mcp.ts';
import { nodeFS } from './platform-node.ts';
import { err, ok } from './result.ts';

const flushed = (outcomes: readonly FlushOutcome[], lastError: ToolError | null = null): FlushEnd => ({ kind: 'flushed', key: 'example.com/o/r', outcomes, lastError });

const POSTED: FlushOutcome = { kind: 'posted', trip: null };
const FAILED: FlushOutcome = { kind: 'failed' };

// Windows has no POSIX modes: chmod there only sets or clears read-only.
const isPOSIX = process.platform !== 'win32';

describe('reasonOf', () => {
  it('folds whitespace and newlines into single spaces and trims the ends', () => {
    expect(reasonOf('  Command failed: git rev-parse\n\n  --show-toplevel \t')).toBe('Command failed: git rev-parse --show-toplevel');
  });

  it('keeps 200 characters and cuts the 201st', () => {
    expect(reasonOf('a'.repeat(200))).toBe('a'.repeat(200));
    expect(reasonOf('a'.repeat(201))).toBe('a'.repeat(200));
  });

  it('redacts what looks like a secret', () => {
    expect(reasonOf('fatal: https://me:ghp_abcdefghijklmnopqrstuvwxyz0123456789AB@example.com/o/r')).toBe('fatal: https://[redacted]@example.com/o/r');
  });
});

describe('flushOutcomeOf', () => {
  it.each<[string, FlushEnd, ReturnType<typeof flushOutcomeOf>]>([
    ['missing arguments', { kind: 'badArgs' }, { outcome: 'bad-args', reason: 'missing session id or cwd' }],
    ['memory off', { kind: 'gateClosed', gate: { kind: 'off' } }, { outcome: 'gate-off', reason: 'memory is off: no board URL, or BOT2CH_MEMORY_DISABLED=1' }],
    [
      'a project not opted in',
      { kind: 'gateClosed', gate: { kind: 'notRecorded', key: 'example.com/o/r' } },
      { outcome: 'not-recorded', reason: 'the project is not opted in', key: 'example.com/o/r' },
    ],
    [
      'an opted-in project the person has not approved',
      { kind: 'gateClosed', gate: { kind: 'unapproved', key: 'example.com/o/r', dataDir: '/data' } },
      { outcome: 'not-approved', reason: 'the project is opted in, but nobody approved it (approve.ts)', key: 'example.com/o/r' },
    ],
    [
      'a git that failed',
      { kind: 'gateClosed', gate: { kind: 'unknown', reason: 'timed out: Command failed:\n git rev-parse' } },
      { outcome: 'git-failed', reason: 'git: timed out: Command failed: git rev-parse; the batch waits for the next Stop' },
    ],
    [
      'a data dir not known to be private',
      { kind: 'gateClosed', gate: { kind: 'insecureDir', dir: '/data' } },
      { outcome: 'insecure-dir', reason: "/data is not known to be the owner's alone (chmod 700 failed): nothing is recorded" },
    ],
    [
      'an identity it could not load',
      { kind: 'identityFailed', key: 'example.com/o/r', error: { kind: 'io', code: 'EACCES' } },
      { outcome: 'identity-failed', reason: 'identity: io EACCES', key: 'example.com/o/r' },
    ],
    ['an identity error without a code', { kind: 'identityFailed', key: 'k', error: { kind: 'io', code: null } }, { outcome: 'identity-failed', reason: 'identity: io unknown', key: 'k' }],
    [
      'a turn the guard kept out of the spool',
      { kind: 'unspooled', key: 'k', posted: 0, unspooled: { dir: '/data/spool', error: { kind: 'io', code: 'EINSECURE' } } },
      { outcome: 'insecure-dir', reason: "/data/spool is not known to be the owner's alone (chmod 700 failed): a turn was not spooled", key: 'k', posted: 0 },
    ],
    [
      'a turn the host would not spool, after a post',
      { kind: 'unspooled', key: 'k', posted: 1, unspooled: { dir: '/data/spool', error: { kind: 'io', code: 'EACCES' } } },
      { outcome: 'failed', reason: 'spool: io EACCES; a turn was not spooled', key: 'k', posted: 1 },
    ],
    [
      'a spool error without a code',
      { kind: 'unspooled', key: 'k', posted: 0, unspooled: { dir: '/data/spool', error: { kind: 'io', code: null } } },
      { outcome: 'failed', reason: 'spool: io unknown; a turn was not spooled', key: 'k', posted: 0 },
    ],
  ])('%s', (_name, end, expected) => {
    expect(flushOutcomeOf(end)).toEqual(expected);
  });

  it.each<[string, FlushEnd, ReturnType<typeof flushOutcomeOf>]>([
    ['batches that all posted', flushed([POSTED, POSTED, { kind: 'nothing' }]), { outcome: 'posted', reason: '2 batch(es) posted', key: 'example.com/o/r', posted: 2 }],
    [
      'a refused record, then posts',
      flushed([{ kind: 'refused', reason: 'tool VALIDATION_FAILED' }, POSTED, { kind: 'nothing', aside: 1 }]),
      { outcome: 'refused', reason: 'tool VALIDATION_FAILED; 1 refused record(s) set aside, each tried again after a day', key: 'example.com/o/r', posted: 1 },
    ],
    [
      'a refused record in a run that had no time left to look for more',
      flushed([{ kind: 'refused', reason: 'http 413' }]),
      { outcome: 'refused', reason: 'http 413; 1 refused record(s) set aside, each tried again after a day', key: 'example.com/o/r', posted: 0 },
    ],
    [
      'a later run while a refused record is still set aside',
      flushed([POSTED, POSTED, { kind: 'nothing', aside: 2 }]),
      { outcome: 'posted', reason: '2 batch(es) posted; 2 refused record(s) set aside, each tried again after a day', key: 'example.com/o/r', posted: 2 },
    ],
    [
      'a failure after a refused record',
      flushed([{ kind: 'refused', reason: 'http 413' }, FAILED], { kind: 'http', status: 503 }),
      { outcome: 'failed', reason: 'http 503; the batch waits for the next Stop', key: 'example.com/o/r', posted: 0 },
    ],
    ['one batch that posted', flushed([POSTED]), { outcome: 'posted', reason: '1 batch(es) posted', key: 'example.com/o/r', posted: 1 }],
    ['nothing to claim', flushed([{ kind: 'nothing' }]), { outcome: 'empty', reason: 'nothing to post', key: 'example.com/o/r', posted: 0 }],
    ['a batch that held nothing', flushed([{ kind: 'empty' }, { kind: 'nothing' }]), { outcome: 'empty', reason: 'nothing to post', key: 'example.com/o/r', posted: 0 }],
    ['no flush at all', flushed([]), { outcome: 'empty', reason: 'nothing to post', key: 'example.com/o/r', posted: 0 }],
    [
      'a post after a key already in use',
      flushed([POSTED], { kind: 'tool', code: 'IDEMPOTENCY_KEY_IN_USE', body: null }),
      { outcome: 'posted', reason: '1 batch(es) posted', key: 'example.com/o/r', posted: 1 },
    ],
    [
      'a failure after a post',
      flushed([POSTED, FAILED], { kind: 'http', status: 503 }),
      { outcome: 'failed', reason: 'http 503; the batch waits for the next Stop', key: 'example.com/o/r', posted: 1 },
    ],
    [
      'a network failure',
      flushed([FAILED], { kind: 'network', message: 'connect ECONNREFUSED 127.0.0.1:9' }),
      { outcome: 'failed', reason: 'network; the batch waits for the next Stop', key: 'example.com/o/r', posted: 0 },
    ],
    [
      'a tool error',
      flushed([FAILED], { kind: 'tool', code: 'RATE_LIMITED', body: { secret: 'x' } }),
      { outcome: 'failed', reason: 'tool RATE_LIMITED; the batch waits for the next Stop', key: 'example.com/o/r', posted: 0 },
    ],
    [
      'a protocol error',
      flushed([FAILED], { kind: 'protocol', message: 'body text' }),
      { outcome: 'failed', reason: 'protocol; the batch waits for the next Stop', key: 'example.com/o/r', posted: 0 },
    ],
    ['a failure without an error', flushed([FAILED]), { outcome: 'failed', reason: 'unknown; the batch waits for the next Stop', key: 'example.com/o/r', posted: 0 }],
    ['a failure with no login', flushed([FAILED], { kind: 'unauthorized', reason: 'notLoggedIn' }), { outcome: 'unauthorized', reason: 'notLoggedIn', key: 'example.com/o/r', posted: 0 }],
    // Straight to an Access-guarded board, with no Portal set up: no login is the cause, not the Access policy (>>325).
    ['a failure Access blocked', flushed([POSTED, FAILED], { kind: 'unauthorized', reason: 'accessBlocked' }), { outcome: 'unauthorized', reason: 'notLoggedIn', key: 'example.com/o/r', posted: 1 }],
    ['a failure the Portal denied', flushed([FAILED], { kind: 'unauthorized', reason: 'portalDenied' }), { outcome: 'unauthorized', reason: 'portalDenied', key: 'example.com/o/r', posted: 0 }],
  ])('%s', (_name, end, expected) => {
    expect(flushOutcomeOf(end)).toEqual(expected);
  });
});

describe('flushOutcomeOf, a flush that says why it failed', () => {
  it('names that reason over the last call, which went well', () => {
    expect(flushOutcomeOf({ kind: 'flushed', key: 'k', outcomes: [{ kind: 'failed', reason: 'thread lookup: more are left' }], lastError: null })).toEqual({
      outcome: 'failed',
      reason: 'thread lookup: more are left; the batch waits for the next Stop',
      key: 'k',
      posted: 0,
    });
  });
});

describe('withUnspooled', () => {
  const unspooled: Unspooled = { dir: '/data/spool', error: { kind: 'io', code: 'EINSECURE' } };

  it('leaves the end as it is when every append was spooled', () => {
    expect(withUnspooled(flushed([{ kind: 'nothing' }]), null)).toEqual(flushed([{ kind: 'nothing' }]));
  });

  // An empty flush would hide why: the turn never reached the spool.
  it.each<[string, FlushEnd, number]>([
    ['nothing to post', flushed([{ kind: 'nothing' }]), 0],
    ['batches that posted', flushed([POSTED, POSTED, { kind: 'nothing' }]), 2],
    // Later runs count a refused record again; the append that failed is named only here.
    ['a record that was refused', flushed([{ kind: 'refused', reason: 'http 413' }, POSTED, { kind: 'nothing', aside: 1 }]), 1],
  ])('names the append that failed over %s, with what was posted', (_name, end, posted) => {
    expect(withUnspooled(end, unspooled)).toEqual({ kind: 'unspooled', key: 'example.com/o/r', posted, unspooled });
  });

  it.each<[string, FlushEnd]>([
    ['a post that failed', flushed([FAILED], { kind: 'http', status: 503 })],
    ['a login that is missing', flushed([FAILED], { kind: 'unauthorized', reason: 'notLoggedIn' })],
    ['a closed gate', { kind: 'gateClosed', gate: { kind: 'off' } }],
    ['an identity it could not load', { kind: 'identityFailed', key: 'k', error: { kind: 'io', code: 'EACCES' } }],
    ['a stopped run', { kind: 'stopped', reason: 'hard stop' }],
  ])("keeps %s: the flush's own failure comes first", (_name, end) => {
    expect(withUnspooled(end, unspooled)).toEqual(end);
  });
});

describe('the stopped child', () => {
  it('is a failure whose batch waits, with the stop reason', () => {
    expect(flushOutcomeOf({ kind: 'stopped', reason: 'hard stop' })).toStrictEqual({ outcome: 'failed', reason: 'hard stop; the batch waits for the next Stop' });
  });

  it.each<[string, unknown, boolean, string]>([
    ['the hard stop', undefined, true, 'hard stop'],
    ['an uncaught Error', new TypeError('secret text'), false, 'uncaught: TypeError'],
    ['an uncaught non-Error', 'boom', false, 'uncaught: string'],
    ['an uncaught undefined', undefined, false, 'uncaught: undefined'],
  ])('names %s', (_name, thrown, hardStop, expected) => {
    expect(stopReasonOf(thrown, hardStop)).toBe(expected);
  });
});

describe('lastFlushOf', () => {
  const at = new Date('2026-12-21T01:02:03.004Z');

  it('names the writer it is given: the mod writes its own records', () => {
    expect(lastFlushOf({ kind: 'badArgs' }, new Date(0), 's1', 'mod').writer).toBe('mod');
  });

  it('stamps the record with the version, the time, the writer and the first 8 characters of the session', () => {
    expect(lastFlushOf(flushed([POSTED]), at, '1a2b3c4d5e6f', 'flush-child')).toEqual({
      v: 1,
      at: '2026-12-21T01:02:03.004Z',
      writer: 'flush-child',
      outcome: 'posted',
      reason: '1 batch(es) posted',
      key: 'example.com/o/r',
      session: '1a2b3c4d',
      posted: 1,
    });
  });

  it('leaves out the session, the key and the count when there are none', () => {
    expect(lastFlushOf({ kind: 'badArgs' }, at, undefined, 'flush-child')).toStrictEqual({
      v: 1,
      at: '2026-12-21T01:02:03.004Z',
      writer: 'flush-child',
      outcome: 'bad-args',
      reason: 'missing session id or cwd',
    });
    expect(lastFlushOf({ kind: 'badArgs' }, at, '', 'flush-child')).not.toHaveProperty('session');
  });

  it('keeps a session shorter than 8 characters whole', () => {
    expect(lastFlushOf({ kind: 'badArgs' }, at, 's1', 'flush-child').session).toBe('s1');
  });
});

describe('serializeLastFlush', () => {
  it('writes one JSON line in the agreed order, with the optional fields only when known', () => {
    const record = lastFlushOf(flushed([POSTED]), new Date('2026-12-21T01:02:03.004Z'), 'abcdefghij', 'flush-child');
    expect(serializeLastFlush(record)).toBe(
      '{"v":1,"at":"2026-12-21T01:02:03.004Z","writer":"flush-child","outcome":"posted","reason":"1 batch(es) posted","key":"example.com/o/r","session":"abcdefgh","posted":1}\n',
    );
    expect(serializeLastFlush(lastFlushOf({ kind: 'gateClosed', gate: { kind: 'off' } }, new Date(0), undefined, 'flush-child'))).toBe(
      '{"v":1,"at":"1970-01-01T00:00:00.000Z","writer":"flush-child","outcome":"gate-off","reason":"memory is off: no board URL, or BOT2CH_MEMORY_DISABLED=1"}\n',
    );
  });
});

describe('readLastFlush', () => {
  const full: LastFlush = { v: 1, at: '2026-12-21T01:02:03.004Z', writer: 'flush-child', outcome: 'failed', reason: 'http 503', key: 'example.com/o/r', session: 'abcdefgh', posted: 0 };

  it('reads back what serializeLastFlush wrote', () => {
    expect(readLastFlush(serializeLastFlush(full))).toEqual(full);
  });

  it('keeps an outcome and a writer it does not know', () => {
    expect(readLastFlush('{"v":1,"at":"t","writer":"mod","outcome":"later-kind","reason":"r"}')).toEqual({ v: 1, at: 't', writer: 'mod', outcome: 'later-kind', reason: 'r' });
  });

  it.each([
    ['another version', '{"v":2,"at":"t","writer":"w","outcome":"o","reason":"r"}'],
    ['no version', '{"at":"t","writer":"w","outcome":"o","reason":"r"}'],
    ['no time', '{"v":1,"writer":"w","outcome":"o","reason":"r"}'],
    ['no writer', '{"v":1,"at":"t","outcome":"o","reason":"r"}'],
    ['no outcome', '{"v":1,"at":"t","writer":"w","reason":"r"}'],
    ['no reason', '{"v":1,"at":"t","writer":"w","outcome":"o"}'],
    ['a reason that is not a string', '{"v":1,"at":"t","writer":"w","outcome":"o","reason":3}'],
    ['broken JSON', '{"v":1'],
    ['an array', '[1]'],
    ['null', 'null'],
    ['empty text', ''],
  ])('reads %s as null', (_name, text) => {
    expect(readLastFlush(text)).toBeNull();
  });

  it.each([
    ['a key that is not a string', '"key":1'],
    ['a session that is not a string', '"session":true'],
    ['a negative count', '"posted":-1'],
    ['a fractional count', '"posted":1.5'],
    ['a count that is a string', '"posted":"2"'],
  ])('drops %s', (_name, field) => {
    expect(readLastFlush(`{"v":1,"at":"t","writer":"w","outcome":"o","reason":"r",${field}}`)).toEqual({ v: 1, at: 't', writer: 'w', outcome: 'o', reason: 'r' });
  });

  it('keeps a count of zero', () => {
    expect(readLastFlush('{"v":1,"at":"t","writer":"w","outcome":"o","reason":"r","posted":0}')).toEqual({ v: 1, at: 't', writer: 'w', outcome: 'o', reason: 'r', posted: 0 });
  });
});

describe('writeLastFlush', () => {
  const dirs = { data: '' };
  afterEach(() => {
    rmSync(dirs.data, { recursive: true, force: true });
  });
  const record = lastFlushOf({ kind: 'badArgs' }, new Date(0), undefined, 'flush-child');

  it('writes last-flush.json under the data dir, private, and leaves no temp file', async () => {
    dirs.data = join(mkdtempSync(join(tmpdir(), 'bot2ch-data-')), 'nested');
    expect(await writeLastFlush(nodeFS, dirs.data, record)).toEqual(ok(undefined));
    // Joined with '/', which Windows reads as a backslash too.
    expect(normalize(lastFlushFileOf(dirs.data))).toBe(join(dirs.data, 'last-flush.json'));
    expect(readFileSync(join(dirs.data, 'last-flush.json'), 'utf8')).toBe(serializeLastFlush(record));
    expect(readdirSync(dirs.data)).toEqual(['last-flush.json']);
  });

  it.runIf(isPOSIX)('writes last-flush.json 0600 in a data dir it makes 0700', async () => {
    dirs.data = join(mkdtempSync(join(tmpdir(), 'bot2ch-data-')), 'nested');
    await writeLastFlush(nodeFS, dirs.data, record);
    expect(statSync(join(dirs.data, 'last-flush.json')).mode & 0o777).toBe(0o600);
    expect(statSync(dirs.data).mode & 0o777).toBe(0o700);
  });

  it('overwrites the record of the run before', async () => {
    dirs.data = mkdtempSync(join(tmpdir(), 'bot2ch-data-'));
    writeFileSync(join(dirs.data, 'last-flush.json'), 'old');
    await writeLastFlush(nodeFS, dirs.data, record);
    expect(readFileSync(join(dirs.data, 'last-flush.json'), 'utf8')).toBe(serializeLastFlush(record));
  });

  it('returns the error of a rename that fails', async () => {
    dirs.data = mkdtempSync(join(tmpdir(), 'bot2ch-data-'));
    mkdirSync(join(dirs.data, 'last-flush.json', 'taken'), { recursive: true });
    expect(await writeLastFlush(nodeFS, dirs.data, record)).toMatchObject({ ok: false, error: { kind: 'io' } });
  });

  it('returns an IO error when the data dir cannot be made', async () => {
    dirs.data = mkdtempSync(join(tmpdir(), 'bot2ch-data-'));
    writeFileSync(join(dirs.data, 'file'), '');
    expect(await writeLastFlush(nodeFS, join(dirs.data, 'file', 'data'), record)).toEqual(err({ kind: 'io', code: 'ENOTDIR' }));
  });
});

describe('writeLastFlushSync', () => {
  const dirs = { data: '' };
  afterEach(() => {
    rmSync(dirs.data, { recursive: true, force: true });
  });
  const record = lastFlushOf({ kind: 'stopped', reason: 'hard stop' }, new Date(0), 'abcdefghij', 'flush-child');

  it('writes the same private file as writeLastFlush, over the one before, and leaves no temp file', () => {
    dirs.data = mkdtempSync(join(tmpdir(), 'bot2ch-data-'));
    const nested = join(dirs.data, 'nested');
    expect(writeLastFlushSync(nested, lastFlushOf({ kind: 'badArgs' }, new Date(0), undefined, 'flush-child'))).toEqual(ok(undefined));
    expect(writeLastFlushSync(nested, record)).toEqual(ok(undefined));
    expect(readFileSync(lastFlushFileOf(nested), 'utf8')).toBe(serializeLastFlush(record));
    expect(readdirSync(nested)).toEqual(['last-flush.json']);
  });

  it.runIf(isPOSIX)('writes the file 0600 in a data dir it makes 0700, as writeLastFlush does', () => {
    dirs.data = mkdtempSync(join(tmpdir(), 'bot2ch-data-'));
    const nested = join(dirs.data, 'nested');
    writeLastFlushSync(nested, record);
    expect(statSync(lastFlushFileOf(nested)).mode & 0o777).toBe(0o600);
    expect(statSync(nested).mode & 0o777).toBe(0o700);
  });

  it('returns an IO error instead of throwing when the data dir cannot be made', () => {
    dirs.data = mkdtempSync(join(tmpdir(), 'bot2ch-data-'));
    writeFileSync(join(dirs.data, 'file'), '');
    expect(writeLastFlushSync(join(dirs.data, 'file', 'data'), record)).toEqual(err({ kind: 'io', code: 'ENOTDIR' }));
  });
});

describe('createFlushLog', () => {
  const answering = (...answers: readonly ReturnType<MCPClient['call']>[]): MCPClient => {
    const call = vi.fn<MCPClient['call']>();
    answers.forEach((answer) => call.mockReturnValueOnce(answer));
    return { call };
  };

  it('ends with the outcomes of every flush it tracked and the key', async () => {
    const log = createFlushLog();
    const flush = log.track(vi.fn<() => Promise<FlushOutcome>>().mockResolvedValueOnce(POSTED).mockResolvedValueOnce({ kind: 'nothing' }));
    expect(await flush()).toEqual(POSTED);
    expect(await flush()).toEqual({ kind: 'nothing' });
    expect(log.endOf('k')).toEqual({ kind: 'flushed', key: 'k', outcomes: [POSTED, { kind: 'nothing' }], lastError: null });
  });

  it('passes calls through and keeps the error of the last call only', async () => {
    const log = createFlushLog();
    const client = log.watch(answering(Promise.resolve(err({ kind: 'http', status: 503 })), Promise.resolve(ok('x')), Promise.resolve(err({ kind: 'network', message: 'm' }))));
    expect(await client.call('post', { a: 1 })).toEqual(err({ kind: 'http', status: 503 }));
    expect(log.endOf('k')).toMatchObject({ lastError: { kind: 'http', status: 503 } });
    expect(await client.call('post', {})).toEqual(ok('x'));
    expect(log.endOf('k')).toMatchObject({ lastError: null });
    expect(await client.call('post', {})).toEqual(err({ kind: 'network', message: 'm' }));
    expect(log.endOf('k')).toMatchObject({ lastError: { kind: 'network', message: 'm' } });
  });

  it('hands the call its name and arguments', async () => {
    const inner = answering(Promise.resolve(ok(null)));
    await createFlushLog().watch(inner).call('post', { a: 1 });
    expect(inner.call).toHaveBeenCalledWith('post', { a: 1 });
  });
});
