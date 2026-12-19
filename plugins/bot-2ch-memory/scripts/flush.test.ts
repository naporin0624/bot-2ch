import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { renderDigest, type DigestMeta } from './digest.ts';
import type { SpoolEvent } from './events.ts';
import { MAX_RESOLVES } from './flush-machine.ts';
import { failureEvent, isTransient, postFailureEvent, runFlush, type FlushDeps } from './flush.ts';
import type { MCPClient, ToolError } from './mcp.ts';
import { err, ok, type Result } from './result.ts';
import { appendEvent, claim, STALE_FLUSH_MS } from './spool.ts';
import type { RunCommand, RunError } from './summarize.ts';
import type { ThreadCache, ThreadRef } from './thread.ts';

let dataDir = '';
beforeEach(() => {
  dataDir = mkdtempSync(join(tmpdir(), 'bot2ch-flush-'));
});
afterEach(() => {
  rmSync(dataDir, { recursive: true, force: true });
});

const KEY = 'o/r';
const SENT_KEY = 'mem-s1-1000';
// sha256('o/r') in hex, first 16 characters
const PENDING = 'pending-964584196b5c2751-';
const FLUSHING = 'flushing-964584196b5c2751-';
const SESSION = 'session-964584196b5c2751-';
const KEY_HASH = '964584196b5c2751';
const sha16 = (text: string): string => createHash('sha256').update(text).digest('hex').slice(0, 16);
const meta: DigestMeta = { sessionID: 's1', agent: 'claude-code', model: 'opus', home: '/home/u' };
const events: SpoolEvent[] = [
  { kind: 'prompt', text: 'テストを直して' },
  { kind: 'edit', path: 'a.ts' },
];
const digest = renderDigest(events, meta) ?? '';

type Call = { name: string; args: Record<string, unknown> };
const fakeClient = (handler: (call: Call, index: number) => Result<unknown, ToolError>) => {
  const calls: Call[] = [];
  const client: MCPClient = {
    call: async (name, args) => {
      const call = { name, args: { ...args } };
      calls.push(call);
      return handler(call, calls.length - 1);
    },
  };
  return { calls, client };
};
const memoryCache = (initial: Record<string, ThreadRef> = {}): ThreadCache & { sets: [string, ThreadRef][]; deletes: string[] } => {
  const store = new Map(Object.entries(initial));
  const sets: [string, ThreadRef][] = [];
  const deletes: string[] = [];
  return {
    sets,
    deletes,
    get: (key) => store.get(key) ?? null,
    set: (key, ref) => {
      store.set(key, ref);
      sets.push([key, ref]);
    },
    delete: (key) => {
      store.delete(key);
      deletes.push(key);
    },
  };
};
const unusedRun: RunCommand = async () => {
  throw new Error('run must not be called');
};
const depsWith = (client: MCPClient, cache: ThreadCache, overrides: Partial<FlushDeps> = {}): FlushDeps => ({
  dataDir,
  sessionID: 's1',
  client,
  board: 'agent-memory',
  author: 'claude-code#secret:claude-code',
  key: KEY,
  cache,
  meta,
  summarizer: 'none',
  run: unusedRun,
  now: () => 1000,
  ...overrides,
});
const spoolFiles = (): string[] => (existsSync(join(dataDir, 'spool')) ? readdirSync(join(dataDir, 'spool')).sort() : []);
const spool = async (items: readonly SpoolEvent[] = events): Promise<void> => {
  for (const event of items) await appendEvent(dataDir, 's1', KEY, event);
};
const tool = (code: string, body: object = {}): ToolError => ({ kind: 'tool', code, body: { code, ...body } });
const keyInUse = tool('VALIDATION_FAILED', { message: 'invalid input: idempotency_key' });
const cached = (): ReturnType<typeof memoryCache> => memoryCache({ [KEY]: { threadID: 'T1', part: 1 } });
const postCall = (body = digest): Call => ({ name: 'post', args: { thread_id: 'T1', author: 'claude-code#secret:claude-code', body, idempotency_key: SENT_KEY } });

describe('isTransient', () => {
  it.each<[string, ToolError, boolean]>([
    ['a network error', { kind: 'network', message: 'reset' }, true],
    ['HTTP 500', { kind: 'http', status: 500 }, true],
    ['HTTP 503', { kind: 'http', status: 503 }, true],
    ['HTTP 499', { kind: 'http', status: 499 }, false],
    ['HTTP 429', { kind: 'http', status: 429 }, true],
    ['HTTP 428', { kind: 'http', status: 428 }, false],
    ['HTTP 430', { kind: 'http', status: 430 }, false],
    ['HTTP 403', { kind: 'http', status: 403 }, false],
    ['HTTP 401', { kind: 'http', status: 401 }, false],
    ['RATE_LIMITED', tool('RATE_LIMITED', { retryable: false }), true],
    ['a retryable tool error', tool('STORAGE_FAILED', { retryable: true }), true],
    ['a non-retryable tool error', tool('THREAD_ARCHIVED', { retryable: false }), false],
    ['a truthy non-boolean retryable', tool('X', { retryable: 'yes' }), false],
    ['a tool error whose body is not an object', { kind: 'tool', code: 'X', body: 'retryable' }, false],
    ['a tool error whose body is null', { kind: 'tool', code: 'X', body: null }, false],
    ['a protocol error', { kind: 'protocol', message: 'bad' }, false],
  ])('%s → %s', (_name, error, expected) => {
    expect(isTransient(error)).toBe(expected);
  });
});

describe('event mapping', () => {
  it('failureEvent splits transient from fatal', () => {
    expect(failureEvent({ kind: 'http', status: 502 })).toEqual({ kind: 'transientError' });
    expect(failureEvent({ kind: 'http', status: 403 })).toEqual({ kind: 'fatalError' });
  });

  it('postFailureEvent reads key-in-use as posted, THREAD_FULL as full, a gone thread as gone, then transient or fatal', () => {
    expect(postFailureEvent(keyInUse, SENT_KEY)).toEqual({ kind: 'posted' });
    expect(postFailureEvent(tool('THREAD_FULL'), SENT_KEY)).toEqual({ kind: 'threadFull' });
    expect(postFailureEvent({ kind: 'network', message: 'x' }, SENT_KEY)).toEqual({ kind: 'transientError' });
    expect(postFailureEvent(tool('VALIDATION_FAILED', { message: 'invalid input: body' }), SENT_KEY)).toEqual({ kind: 'fatalError' });
    expect(postFailureEvent(tool('THREAD_NOT_FOUND', { retryable: true }), SENT_KEY)).toEqual({ kind: 'threadGone' });
    expect(postFailureEvent(tool('THREAD_ARCHIVED', { retryable: true }), SENT_KEY)).toEqual({ kind: 'threadGone' });
    expect(postFailureEvent({ kind: 'http', status: 429 }, SENT_KEY)).toEqual({ kind: 'transientError' });
  });
});

describe('runFlush', () => {
  it('returns nothing without a call when nothing was spooled', async () => {
    const { calls, client } = fakeClient(() => ok({}));
    expect(await runFlush(depsWith(client, cached()))).toEqual({ kind: 'nothing' });
    expect(calls).toEqual([]);
  });

  it('posts the batch once under mem-<batchID> and discards it', async () => {
    await spool();
    const { calls, client } = fakeClient(() => ok({ no: 5, trip: 'abcdefghij' }));
    expect(await runFlush(depsWith(client, cached()))).toEqual({ kind: 'posted', trip: 'abcdefghij' });
    expect(calls).toEqual([postCall()]);
    expect(spoolFiles()).toEqual([]);
  });

  it('reports a null trip when the response has none', async () => {
    await spool();
    const { client } = fakeClient(() => ok({ no: 5 }));
    expect(await runFlush(depsWith(client, cached()))).toEqual({ kind: 'posted', trip: null });
  });

  it('resolves the thread before posting when the cache is empty', async () => {
    await spool();
    const cache = memoryCache();
    const { calls, client } = fakeClient(({ name }) => (name === 'list_threads' ? ok({ threads: [{ id: 'T1', title: 'memory: o/r', state: 'open' }] }) : ok({ no: 1 })));
    expect(await runFlush(depsWith(client, cache))).toEqual({ kind: 'posted', trip: null });
    expect(calls.map((call) => call.name)).toEqual(['list_threads', 'post']);
    expect(calls[1]).toEqual(postCall());
  });

  it('writes nothing for an empty turn and drops its spool', async () => {
    await spool([{ kind: 'last', text: 'はい' }]);
    const { calls, client } = fakeClient(() => ok({}));
    expect(await runFlush(depsWith(client, cached()))).toEqual({ kind: 'empty' });
    expect(calls).toEqual([]);
    expect(spoolFiles()).toEqual([]);
  });

  it('on THREAD_FULL lists again and posts to the part another participant opened, with the same key', async () => {
    await spool();
    const cache = cached();
    const { calls, client } = fakeClient(({ name, args }) => {
      if (name === 'list_threads')
        return ok({
          threads: [
            { id: 'T1', title: 'memory: o/r', state: 'full' },
            { id: 'T2', title: 'memory: o/r Part2', state: 'open' },
          ],
        });
      return args['thread_id'] === 'T1' ? err(tool('THREAD_FULL')) : ok({ no: 1, trip: 'tripTRIP01' });
    });
    expect(await runFlush(depsWith(client, cache))).toEqual({ kind: 'posted', trip: 'tripTRIP01' });
    expect(calls.map((call) => [call.name, call.args['thread_id'] ?? null, call.args['idempotency_key'] ?? null])).toEqual([
      ['post', 'T1', SENT_KEY],
      ['list_threads', null, null],
      ['post', 'T2', SENT_KEY],
    ]);
    expect(cache.deletes).toEqual([KEY]);
    expect(cache.sets).toEqual([[KEY, { threadID: 'T2', part: 2 }]]);
    expect(spoolFiles()).toEqual([]);
  });

  it('on THREAD_FULL opens the next part when nobody has, then posts the batch there', async () => {
    await spool();
    const { calls, client } = fakeClient(({ name, args }) => {
      if (name === 'list_threads') return ok({ threads: [{ id: 'T1', title: 'memory: o/r', state: 'full' }] });
      if (name === 'create_thread') return ok({ thread_id: 'T2' });
      return args['thread_id'] === 'T1' ? err(tool('THREAD_FULL')) : ok({});
    });
    expect(await runFlush(depsWith(client, cached()))).toEqual({ kind: 'posted', trip: null });
    expect(calls.map((call) => call.name)).toEqual(['post', 'list_threads', 'create_thread', 'post']);
    expect(calls[2]?.args).toMatchObject({ title: 'memory: o/r Part2', idempotency_key: `mem-thread-${KEY_HASH}-2` });
    expect(calls[3]?.args).toMatchObject({ thread_id: 'T2', body: digest, idempotency_key: SENT_KEY });
  });

  it('treats a key already in use after THREAD_FULL as posted', async () => {
    await spool();
    const { client } = fakeClient(({ name, args }) => {
      if (name === 'list_threads') return ok({ threads: [{ id: 'T2', title: 'memory: o/r Part2', state: 'open' }] });
      return err(args['thread_id'] === 'T1' ? tool('THREAD_FULL') : keyInUse);
    });
    expect(await runFlush(depsWith(client, cached()))).toEqual({ kind: 'posted', trip: null });
    expect(spoolFiles()).toEqual([]);
  });

  it(`fails after ${MAX_RESOLVES} resolutions that keep meeting THREAD_FULL instead of looping`, async () => {
    await spool();
    const { calls, client } = fakeClient(({ name }) => {
      if (name === 'list_threads') return ok({ threads: [{ id: 'T1', title: 'memory: o/r', state: 'open' }] });
      return name === 'create_thread' ? ok({ thread_id: 'T2' }) : err(tool('THREAD_FULL'));
    });
    expect(await runFlush(depsWith(client, cached()))).toEqual({ kind: 'failed' });
    expect(calls.filter((call) => call.name === 'post')).toHaveLength(MAX_RESOLVES);
    expect(spoolFiles()).toEqual([`${PENDING}s1-1000.jsonl`]);
  });

  it('restores the batch when the thread after THREAD_FULL cannot be resolved', async () => {
    await spool();
    const { calls, client } = fakeClient(({ name }) => err(name === 'post' ? tool('THREAD_FULL') : { kind: 'http', status: 502 }));
    expect(await runFlush(depsWith(client, cached()))).toEqual({ kind: 'failed' });
    expect(calls.map((call) => call.name)).toEqual(['post', 'list_threads']);
  });

  it('restores the batch on 403 without retrying, so the next flush re-sends the same key', async () => {
    await spool();
    const forbidden = fakeClient(() => err({ kind: 'http', status: 403 }));
    const cache = cached();
    expect(await runFlush(depsWith(forbidden.client, cache))).toEqual({ kind: 'failed' });
    expect(cache.deletes).toEqual([]);
    expect(forbidden.calls).toEqual([postCall()]);
    expect(spoolFiles()).toEqual([`${PENDING}s1-1000.jsonl`]);
    const later = fakeClient(() => ok({ no: 9 }));
    expect(await runFlush(depsWith(later.client, cached(), { now: () => 2000 }))).toEqual({ kind: 'posted', trip: null });
    expect(later.calls).toEqual([postCall()]);
    expect(spoolFiles()).toEqual([]);
  });

  it('restores the batch when the thread cannot be resolved', async () => {
    await spool();
    const { calls, client } = fakeClient(() => err({ kind: 'network', message: 'down' }));
    expect(await runFlush(depsWith(client, memoryCache()))).toEqual({ kind: 'failed' });
    expect(calls.map((call) => call.name)).toEqual(['list_threads']);
    expect(spoolFiles()).toEqual([`${PENDING}s1-1000.jsonl`]);
  });

  it('retries a transient failure and posts on a later attempt', async () => {
    await spool();
    const { calls, client } = fakeClient((_call, index) => (index === 0 ? err({ kind: 'http', status: 500 }) : ok({ no: 2 })));
    expect(await runFlush(depsWith(client, cached()))).toEqual({ kind: 'posted', trip: null });
    expect(calls).toEqual([postCall(), postCall()]);
  });

  it('gives up after three transient failures and restores the batch', async () => {
    await spool();
    const { calls, client } = fakeClient(() => err(tool('RATE_LIMITED', { retryable: true })));
    expect(await runFlush(depsWith(client, cached()))).toEqual({ kind: 'failed' });
    expect(calls).toHaveLength(3);
    expect(spoolFiles()).toEqual([`${PENDING}s1-1000.jsonl`]);
  });

  it('treats a key already in use as posted and discards the batch', async () => {
    await spool();
    const { calls, client } = fakeClient(() => err(keyInUse));
    expect(await runFlush(depsWith(client, cached()))).toEqual({ kind: 'posted', trip: null });
    expect(calls).toHaveLength(1);
    expect(spoolFiles()).toEqual([]);
  });

  it('leaves a batch restored by another project to that project', async () => {
    await spool();
    await runFlush(depsWith(fakeClient(() => err({ kind: 'http', status: 401 })).client, cached()));
    const other = fakeClient(() => ok({}));
    expect(await runFlush(depsWith(other.client, memoryCache({ 'o/other': { threadID: 'T9', part: 1 } }), { sessionID: 's2', key: 'o/other' }))).toEqual({ kind: 'nothing' });
    expect(other.calls).toEqual([]);
    const own = fakeClient(() => ok({}));
    expect(await runFlush(depsWith(own.client, cached(), { sessionID: 's2' }))).toEqual({ kind: 'posted', trip: null });
    expect(own.calls).toEqual([postCall()]);
  });

  it('posts this session’s spool before a pending batch from another session', async () => {
    await spool();
    await runFlush(depsWith(fakeClient(() => err({ kind: 'http', status: 401 })).client, cached()));
    await appendEvent(dataDir, 's2', KEY, { kind: 'command', command: 'pnpm lint' });
    const { calls, client } = fakeClient(() => ok({}));
    await runFlush(depsWith(client, cached(), { sessionID: 's2', now: () => 3000 }));
    await runFlush(depsWith(client, cached(), { sessionID: 's2', now: () => 3000 }));
    expect(calls.map((call) => call.args['idempotency_key'])).toEqual(['mem-s2-3000', SENT_KEY]);
  });

  it('posts the spool a session left behind once it has been idle long enough', async () => {
    for (const event of events) await appendEvent(dataDir, 's2', KEY, event);
    const idleAt = Date.now() + STALE_FLUSH_MS + 1000;
    const { calls, client } = fakeClient(() => ok({}));
    expect(await runFlush(depsWith(client, cached(), { now: () => idleAt }))).toEqual({ kind: 'posted', trip: null });
    expect(calls).toEqual([{ ...postCall(), args: { ...postCall().args, idempotency_key: `mem-s2-${idleAt}` } }]);
    expect(spoolFiles()).toEqual([]);
  });

  it('posts a line appended after the claim in the next flush, and only there', async () => {
    await spool();
    const late: SpoolEvent = { kind: 'command', command: 'pnpm lint' };
    const flushing = join(dataDir, 'spool', `${FLUSHING}s1-1000.jsonl`);
    const { calls, client } = fakeClient(({ name }, index) => {
      if (name === 'post' && index === 0) appendFileSync(flushing, `${JSON.stringify(late)}\n`);
      return ok({});
    });
    expect(await runFlush(depsWith(client, cached()))).toEqual({ kind: 'posted', trip: null });
    expect(calls[0]?.args['body']).toBe(digest);
    expect(spoolFiles()).toEqual([`${SESSION}s1.jsonl`]);
    expect(await runFlush(depsWith(client, cached(), { now: () => 2000 }))).toEqual({ kind: 'posted', trip: null });
    expect(calls[1]?.args['body']).toBe(renderDigest([late], meta));
    expect(spoolFiles()).toEqual([]);
  });

  it('parks only the claimed lines of a failed batch and spools the late ones', async () => {
    await spool();
    const late: SpoolEvent = { kind: 'command', command: 'pnpm lint' };
    const flushing = join(dataDir, 'spool', `${FLUSHING}s1-1000.jsonl`);
    const failing = fakeClient(() => {
      appendFileSync(flushing, `${JSON.stringify(late)}\n`);
      return err({ kind: 'http', status: 403 });
    });
    expect(await runFlush(depsWith(failing.client, cached()))).toEqual({ kind: 'failed' });
    const { calls, client } = fakeClient(() => ok({}));
    await runFlush(depsWith(client, cached(), { now: () => 2000 }));
    await runFlush(depsWith(client, cached(), { now: () => 3000 }));
    expect(calls.map((call) => [call.args['idempotency_key'], call.args['body']])).toEqual([
      ['mem-s1-2000', renderDigest([late], meta)],
      [SENT_KEY, digest],
    ]);
    expect(spoolFiles()).toEqual([]);
  });

  it('keeps posting new turns while a parked batch keeps failing', async () => {
    await spool();
    await runFlush(depsWith(fakeClient(() => err({ kind: 'http', status: 403 })).client, cached()));
    await appendEvent(dataDir, 's2', KEY, { kind: 'command', command: 'pnpm lint' });
    const { calls, client } = fakeClient(({ args }) => (args['idempotency_key'] === SENT_KEY ? err({ kind: 'http', status: 403 }) : ok({ no: 3 })));
    expect(await runFlush(depsWith(client, cached(), { sessionID: 's2', now: () => 2000 }))).toEqual({ kind: 'posted', trip: null });
    expect(calls.map((call) => call.args['idempotency_key'])).toEqual(['mem-s2-2000']);
    expect(spoolFiles()).toEqual([`${PENDING}s1-1000.jsonl`]);
  });

  it('reclaims the batch of a crashed flush and posts it under its original key', async () => {
    await spool();
    await claim(dataDir, 's1', KEY, () => 1000);
    const { calls, client } = fakeClient(() => ok({}));
    expect(await runFlush(depsWith(client, cached(), { sessionID: 's2', now: () => 1000 + STALE_FLUSH_MS }))).toEqual({ kind: 'nothing' });
    expect(calls).toEqual([]);
    expect(await runFlush(depsWith(client, cached(), { sessionID: 's2', now: () => 1001 + STALE_FLUSH_MS }))).toEqual({ kind: 'posted', trip: null });
    expect(calls).toEqual([postCall()]);
    expect(spoolFiles()).toEqual([]);
  });

  // The board keeps a deleted thread's rows: list_threads hides it, but create_thread with its key answers its ID again.
  const boardWithDeletedThread = () =>
    fakeClient(({ name, args }) => {
      if (name === 'list_threads') return ok({ threads: [] });
      if (name === 'create_thread') return ok({ thread_id: args['idempotency_key'] === `mem-thread-${KEY_HASH}-1` ? 'T1' : 'T9', duplicate: args['idempotency_key'] === `mem-thread-${KEY_HASH}-1` });
      return args['thread_id'] === 'T1' ? err(tool('THREAD_NOT_FOUND')) : ok({});
    });

  it('creates a fresh thread when the cached one was deleted', async () => {
    await spool();
    const cache = cached();
    const { calls, client } = boardWithDeletedThread();
    expect(await runFlush(depsWith(client, cache))).toEqual({ kind: 'posted', trip: null });
    expect(calls.map((call) => [call.name, call.args['thread_id'] ?? call.args['idempotency_key'] ?? null])).toEqual([
      ['post', 'T1'],
      ['list_threads', null],
      ['create_thread', `mem-thread-${KEY_HASH}-1-${sha16('T1')}`],
      ['post', 'T9'],
    ]);
    expect(cache.get(KEY)).toEqual({ threadID: 'T9', part: 1 });
    expect(spoolFiles()).toEqual([]);
  });

  it('gets past a deleted thread that its key still names when nothing is cached', async () => {
    await spool();
    const { calls, client } = boardWithDeletedThread();
    expect(await runFlush(depsWith(client, memoryCache()))).toEqual({ kind: 'posted', trip: null });
    expect(calls.filter((call) => call.name === 'post').map((call) => call.args['thread_id'])).toEqual(['T1', 'T9']);
  });

  it('opens the next part past an archived thread', async () => {
    await spool();
    const { calls, client } = fakeClient(({ name, args }) => {
      if (name === 'list_threads') return ok({ threads: [{ id: 'T1', title: 'memory: o/r', state: 'archived' }] });
      if (name === 'create_thread') return ok({ thread_id: 'T2' });
      return args['thread_id'] === 'T1' ? err(tool('THREAD_ARCHIVED')) : ok({});
    });
    expect(await runFlush(depsWith(client, cached()))).toEqual({ kind: 'posted', trip: null });
    expect(calls[2]?.args).toMatchObject({ title: 'memory: o/r Part2', idempotency_key: `mem-thread-${KEY_HASH}-2-${sha16('T1')}` });
    expect(calls[3]?.args['thread_id']).toBe('T2');
  });

  describe('with a summarizer', () => {
    const runReturning = (result: Result<string, RunError>) => {
      const inputs: string[] = [];
      const run: RunCommand = async (_cmd, _args, options) => {
        inputs.push(options.input);
        return result;
      };
      return { inputs, run };
    };

    it('posts the redacted summary', async () => {
      await spool();
      const { inputs, run } = runReturning(ok('**依頼**: 直した ghp_abcdefghijklmnopqrstuvwxyz0123456789'));
      const { calls, client } = fakeClient(() => ok({}));
      await runFlush(depsWith(client, cached(), { summarizer: 'claude', run }));
      expect(inputs).toHaveLength(1);
      expect(inputs[0]).toContain(digest);
      expect(calls[0]?.args['body']).toBe('**依頼**: 直した [redacted]');
    });

    it('writes the home directory in the summary as ~', async () => {
      await spool();
      const { run } = runReturning(ok('**変更**: /home/u/a.ts'));
      const { calls, client } = fakeClient(() => ok({}));
      await runFlush(depsWith(client, cached(), { summarizer: 'claude', run }));
      expect(calls[0]?.args['body']).toBe('**変更**: ~/a.ts');
    });

    it('falls back to the digest when the summarizer fails', async () => {
      await spool();
      const { run } = runReturning(err({ kind: 'timeout' }));
      const { calls, client } = fakeClient(() => ok({}));
      await runFlush(depsWith(client, cached(), { summarizer: 'claude', run }));
      expect(calls).toEqual([postCall()]);
    });

    it('does not summarize an empty turn', async () => {
      await spool([{ kind: 'tool', name: 'Read' }]);
      const { inputs, run } = runReturning(ok('要約'));
      const { client } = fakeClient(() => ok({}));
      expect(await runFlush(depsWith(client, cached(), { summarizer: 'claude', run }))).toEqual({ kind: 'empty' });
      expect(inputs).toEqual([]);
    });
  });
});
