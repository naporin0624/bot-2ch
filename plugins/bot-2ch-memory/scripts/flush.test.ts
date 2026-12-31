import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { nodeFS } from './platform-node.ts';
import { bodyOf, digestOf, renderDigest, repeatingProse, type DigestMeta } from './digest.ts';
import type { SpoolEvent } from './events.ts';
import { MAX_RESOLVES } from './flush-machine.ts';
import { flushBatches, BATCH_WINDOW_MS } from './flush-batches.ts';
import { failureEvent, isTransient, postFailureEvent, runFlush, type FlushDeps, type FlushOutcome } from './flush.ts';
import type { MCPClient, ToolError } from './mcp.ts';
import { MAX_NOTES } from './request-notes.ts';
import { err, ok, type Result } from './result.ts';
import { appendEvent, appendMeta, claim, createFileThreadCache, REFUSED_RETRY_MS, STALE_FLUSH_MS } from './spool.ts';
import type { RunError } from './platform.ts';
import type { Summarizer } from './summarize.ts';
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
// sha256('agent-memory#o/r') in hex, first 16 characters
const KEY_HASH = '9ffc3daa27380353';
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
// A cache whose writes land a tick later, as the file cache's do: an unawaited write is seen as missing.
const nextTick = async (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));
const memoryCache = (initial: Record<string, ThreadRef> = {}): ThreadCache & { sets: [string, ThreadRef][]; deletes: string[] } => {
  const store = new Map(Object.entries(initial));
  const sets: [string, ThreadRef][] = [];
  const deletes: string[] = [];
  return {
    sets,
    deletes,
    get: async (key) => {
      await nextTick();
      return store.get(key) ?? null;
    },
    set: async (key, ref) => {
      await nextTick();
      store.set(key, ref);
      sets.push([key, ref]);
    },
    delete: async (key) => {
      await nextTick();
      store.delete(key);
      deletes.push(key);
    },
  };
};
const unusedSummarizer: Summarizer = async () => {
  throw new Error('the summarizer must not be called');
};
const depsWith = (client: MCPClient, cache: ThreadCache, overrides: Partial<FlushDeps> = {}): FlushDeps => ({
  fs: nodeFS,
  dataDir,
  sessionID: 's1',
  client,
  board: 'agent-memory',
  author: 'claude-code#secret:claude-code',
  key: KEY,
  cache,
  agent: 'claude-code',
  home: '/home/u',
  summarizer: 'none',
  summarize: unusedSummarizer,
  now: () => 1000,
  ...overrides,
});
const spoolFiles = (): string[] => (existsSync(join(dataDir, 'spool')) ? readdirSync(join(dataDir, 'spool')).sort() : []);
const spool = async (items: readonly SpoolEvent[] = events, by: DigestMeta = meta): Promise<void> => {
  for (const event of items) await appendEvent(nodeFS, dataDir, by.sessionID, KEY, event);
  await appendMeta(nodeFS, dataDir, KEY, { sessionID: by.sessionID, agent: by.agent, model: by.model });
};
// What a batch spooled before meta lines existed (or a turn that never reached Stop) is labelled with.
const unlabelled = (sessionID: string): DigestMeta => ({ sessionID, agent: 'claude-code', model: null, home: '/home/u' });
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
    ['not logged in', { kind: 'unauthorized', reason: 'notLoggedIn' }, false],
    ['blocked by Access', { kind: 'unauthorized', reason: 'accessBlocked' }, false],
    ['denied by the Portal', { kind: 'unauthorized', reason: 'portalDenied' }, false],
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
    expect(postFailureEvent(tool('THREAD_NOT_FOUND', { retryable: true }), SENT_KEY)).toEqual({ kind: 'threadGone' });
    expect(postFailureEvent(tool('THREAD_ARCHIVED', { retryable: true }), SENT_KEY)).toEqual({ kind: 'threadGone' });
    expect(postFailureEvent(tool('THREAD_RULES_NOT_MET', { retryable: false }), SENT_KEY)).toEqual({ kind: 'threadRefused' });
    expect(postFailureEvent({ kind: 'http', status: 429 }, SENT_KEY)).toEqual({ kind: 'transientError' });
  });
});

describe('a record the board refuses for good', () => {
  it.each<[string, ToolError]>([
    ['a body the board does not accept', tool('VALIDATION_FAILED', { message: 'invalid input: body.ui[0].elements' })],
    ['a body with more issues than the board lists', tool('VALIDATION_FAILED', { message: 'invalid input: body, body.ui[1].root, (more)' })],
    ['a body that is too large', tool('BODY_TOO_LARGE')],
    ['a body past the storage quota', tool('STORAGE_QUOTA_EXCEEDED')],
    ['a request that is too large', { kind: 'http', status: 413 }],
  ])('%s refuses the record', (_name, error) => {
    expect(postFailureEvent(error, SENT_KEY)).toEqual({ kind: 'recordRefused' });
  });

  // These refuse every record alike, so the round stops and the batch keeps its place.
  it.each<[string, ToolError]>([
    ['a secret that is too short', tool('VALIDATION_FAILED', { message: 'invalid input: author' })],
    ['an author among other issues', tool('VALIDATION_FAILED', { message: 'invalid input: body, author' })],
    ['an argument beside the body', tool('VALIDATION_FAILED', { message: 'invalid input: thread_id' })],
    ['an argument whose name starts like the body', tool('VALIDATION_FAILED', { message: 'invalid input: body_format' })],
    ['an argument whose path ends like the body', tool('VALIDATION_FAILED', { message: 'invalid input: notify.body' })],
    ['a refusal that names nothing', tool('VALIDATION_FAILED')],
    ['another message that ends like one about the body', tool('VALIDATION_FAILED', { message: 'x invalid input: body' })],
    ['another code with the message of one', tool('INTERNAL', { message: 'invalid input: body' })],
    ['a ban', tool('PRINCIPAL_BANNED')],
    ['HTTP 403', { kind: 'http', status: 403 }],
    ['a missing login', { kind: 'unauthorized', reason: 'notLoggedIn' }],
    ['an answer that is no tool result', { kind: 'protocol', message: 'x' }],
  ])('%s does not', (_name, error) => {
    expect(postFailureEvent(error, SENT_KEY)).toEqual({ kind: 'fatalError' });
  });

  const REFUSED = 'refused-964584196b5c2751-';
  const park = (batchID: string): void => {
    mkdirSync(join(dataDir, 'spool'), { recursive: true });
    writeFileSync(join(dataDir, 'spool', `${PENDING}${batchID}.jsonl`), events.map((event) => `${JSON.stringify(event)}\n`).join(''));
  };
  const refusing = (key: string) => fakeClient(({ args }) => (args['idempotency_key'] === key ? err(tool('VALIDATION_FAILED', { message: 'invalid input: body' })) : ok({ no: 3 })));
  const sentKeys = (calls: readonly Call[]): readonly unknown[] => calls.map((call) => call.args['idempotency_key']);
  const stop = async (client: MCPClient, now: number): Promise<readonly FlushOutcome[]> => {
    const outcomes: FlushOutcome[] = [];
    const flush = async (): Promise<FlushOutcome> => {
      const outcome = await runFlush(depsWith(client, cached(), { now: () => now }));
      outcomes.push(outcome);
      return outcome;
    };
    await flushBatches({ flush, saveTrip: async () => undefined, now: () => 0, startedAt: 0, windowMS: BATCH_WINDOW_MS });
    return outcomes;
  };

  it('is set aside with its reason, and the ones behind it go out in the same round', async () => {
    ['a-1', 'b-2', 'c-3'].forEach(park);
    const { calls, client } = refusing('mem-a-1');
    expect(await stop(client, 1000)).toEqual([
      { kind: 'refused', reason: 'tool VALIDATION_FAILED' },
      { kind: 'posted', trip: null },
      { kind: 'posted', trip: null },
      { kind: 'nothing', aside: 1 },
    ]);
    expect(sentKeys(calls)).toEqual(['mem-a-1', 'mem-b-2', 'mem-c-3']);
    expect(spoolFiles()).toEqual([`${REFUSED}a-1.jsonl`]);
  });

  it('is out of the queue by the time the flush answers', async () => {
    park('a-1');
    const rename: typeof nodeFS.rename = async (from, to) => {
      await nextTick();
      return nodeFS.rename(from, to);
    };
    await runFlush(depsWith(refusing('mem-a-1').client, cached(), { fs: { ...nodeFS, rename } }));
    expect(spoolFiles()).toEqual([`${REFUSED}a-1.jsonl`]);
  });

  it('is tried again under its own key once REFUSED_RETRY_MS has passed, and not before', async () => {
    park('a-1');
    await stop(refusing('mem-a-1').client, 1000);
    const early = fakeClient(() => ok({}));
    await stop(early.client, 1000 + REFUSED_RETRY_MS);
    expect(early.calls).toEqual([]);
    const due = fakeClient(() => ok({}));
    expect(await stop(due.client, 1001 + REFUSED_RETRY_MS)).toEqual([{ kind: 'posted', trip: null }, { kind: 'nothing' }]);
    expect(sentKeys(due.calls)).toEqual(['mem-a-1']);
    expect(spoolFiles()).toEqual([]);
  });
});

describe('a waiting record that cannot be read', () => {
  it('does not hold up the next one, and the round ends as a failure that names the cause', async () => {
    mkdirSync(join(dataDir, 'spool'), { recursive: true });
    for (const batchID of ['a-1', 'b-2']) writeFileSync(join(dataDir, 'spool', `${PENDING}${batchID}.jsonl`), events.map((event) => `${JSON.stringify(event)}\n`).join(''));
    const fs: FlushDeps['fs'] = { ...nodeFS, read: async (path) => (path.includes('a-1') ? Promise.reject(Object.assign(new Error('no'), { code: 'EACCES' })) : nodeFS.read(path)) };
    const { calls, client } = fakeClient(() => ok({}));
    expect(await runFlush(depsWith(client, cached(), { fs }))).toEqual({ kind: 'posted', trip: null });
    expect(await runFlush(depsWith(client, cached(), { fs }))).toEqual({ kind: 'failed', reason: 'spool: io EACCES' });
    expect(calls.map((call) => call.args['idempotency_key'])).toEqual(['mem-b-2']);
    expect(spoolFiles()).toEqual([`${PENDING}a-1.jsonl`]);
  });

  it('is named without a code when the error has none', async () => {
    const fs: FlushDeps['fs'] = { ...nodeFS, list: async () => Promise.reject(new Error('odd')) };
    expect(await runFlush(depsWith(fakeClient(() => ok({})).client, cached(), { fs }))).toEqual({ kind: 'failed', reason: 'spool: io unknown' });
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

  it('opens a part of its own past threads whose rules refuse the record, and posts there', async () => {
    await spool();
    const cache = cached();
    const { calls, client } = fakeClient(({ name, args }) => {
      if (name === 'list_threads')
        return ok({
          threads: [
            { id: 'T1', title: 'memory: o/r', state: 'open' },
            { id: 'T8', title: 'memory: o/r Part8', state: 'open' },
          ],
        });
      if (name === 'create_thread') return ok({ thread_id: 'T9' });
      return args['thread_id'] === 'T9' ? ok({}) : err(tool('THREAD_RULES_NOT_MET', { retryable: false }));
    });
    expect(await runFlush(depsWith(client, cache))).toEqual({ kind: 'posted', trip: null });
    expect(calls.map((call) => call.name)).toEqual(['post', 'list_threads', 'create_thread', 'post']);
    expect(calls[2]?.args).toMatchObject({ title: 'memory: o/r Part9' });
    expect(cache.sets).toEqual([[KEY, { threadID: 'T9', part: 9 }]]);
    expect(spoolFiles()).toEqual([]);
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

  it.each(['notLoggedIn', 'portalDenied'] as const)('parks the batch without a retry when the post is unauthorized (%s), and the next flush sends the same key', async (reason) => {
    await spool();
    const refused = fakeClient(() => err({ kind: 'unauthorized', reason }));
    const cache = cached();
    expect(await runFlush(depsWith(refused.client, cache))).toEqual({ kind: 'failed' });
    expect(refused.calls).toEqual([postCall()]);
    expect(cache.deletes).toEqual([]);
    expect(spoolFiles()).toEqual([`${PENDING}s1-1000.jsonl`]);
    const later = fakeClient(() => ok({ no: 9 }));
    expect(await runFlush(depsWith(later.client, cached(), { now: () => 2000 }))).toEqual({ kind: 'posted', trip: null });
    expect(later.calls).toEqual([postCall()]);
    expect(spoolFiles()).toEqual([]);
  });

  it('parks the batch without a retry when resolving the thread is unauthorized', async () => {
    await spool();
    const { calls, client } = fakeClient(() => err({ kind: 'unauthorized', reason: 'accessBlocked' }));
    expect(await runFlush(depsWith(client, memoryCache()))).toEqual({ kind: 'failed' });
    expect(calls.map((call) => call.name)).toEqual(['list_threads']);
    expect(spoolFiles()).toEqual([`${PENDING}s1-1000.jsonl`]);
  });

  it('restores the batch and says why when the listing has no end and no exact title', async () => {
    await spool();
    const { calls, client } = fakeClient(() => ok({ threads: [], next_cursor: 'more' }));
    expect(await runFlush(depsWith(client, memoryCache()))).toEqual({ kind: 'failed', reason: 'thread lookup: no exact title in 6 pages of list_threads, and more are left' });
    expect(new Set(calls.map((call) => call.name))).toEqual(new Set(['list_threads']));
    expect(spoolFiles()).toEqual([`${PENDING}s1-1000.jsonl`]);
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
    await appendEvent(nodeFS, dataDir, 's2', KEY, { kind: 'edit', path: 'src/late.ts' });
    const { calls, client } = fakeClient(() => ok({}));
    await runFlush(depsWith(client, cached(), { sessionID: 's2', now: () => 3000 }));
    await runFlush(depsWith(client, cached(), { sessionID: 's2', now: () => 3000 }));
    expect(calls.map((call) => call.args['idempotency_key'])).toEqual(['mem-s2-3000', SENT_KEY]);
  });

  it('posts the spool a session left behind once it has been idle long enough, labelled with that session', async () => {
    const left: DigestMeta = { sessionID: 's2', agent: 'codex', model: 'gpt-5.6-sol', home: '/home/u' };
    await spool(events, left);
    const idleAt = Date.now() + STALE_FLUSH_MS + 1000;
    const { calls, client } = fakeClient(() => ok({}));
    expect(await runFlush(depsWith(client, cached(), { now: () => idleAt }))).toEqual({ kind: 'posted', trip: null });
    expect(calls).toEqual([{ ...postCall(renderDigest(events, left) ?? ''), args: { ...postCall(renderDigest(events, left) ?? '').args, idempotency_key: `mem-s2-${idleAt}` } }]);
    expect(spoolFiles()).toEqual([]);
  });

  it('labels a pending batch without a meta line with the session in its batch ID, this agent and no model', async () => {
    mkdirSync(join(dataDir, 'spool'), { recursive: true });
    writeFileSync(join(dataDir, 'spool', `${PENDING}s2-500.jsonl`), events.map((event) => `${JSON.stringify(event)}\n`).join(''));
    const { calls, client } = fakeClient(() => ok({}));
    expect(await runFlush(depsWith(client, cached(), { agent: 'codex' }))).toEqual({ kind: 'posted', trip: null });
    expect(calls.map((call) => [call.args['idempotency_key'], call.args['body']])).toEqual([['mem-s2-500', renderDigest(events, { ...unlabelled('s2'), agent: 'codex' })]]);
  });

  it('re-sends a batch another session parked under the same key and the same body', async () => {
    await spool();
    const first = fakeClient(() => err({ kind: 'http', status: 503 }));
    expect(await runFlush(depsWith(first.client, cached()))).toEqual({ kind: 'failed' });
    const later = fakeClient(() => ok({}));
    expect(await runFlush(depsWith(later.client, cached(), { sessionID: 's2', agent: 'codex', now: () => 2000 }))).toEqual({ kind: 'posted', trip: null });
    expect(later.calls).toEqual([first.calls[0]]);
    expect(first.calls[0]).toEqual(postCall());
  });

  it('posts a line appended after the claim in the next flush, and only there', async () => {
    await spool();
    const late: SpoolEvent = { kind: 'edit', path: 'src/late.ts' };
    const flushing = join(dataDir, 'spool', `${FLUSHING}s1-1000.jsonl`);
    const { calls, client } = fakeClient(({ name }, index) => {
      if (name === 'post' && index === 0) appendFileSync(flushing, `${JSON.stringify(late)}\n`);
      return ok({});
    });
    expect(await runFlush(depsWith(client, cached()))).toEqual({ kind: 'posted', trip: null });
    expect(calls[0]?.args['body']).toBe(digest);
    expect(spoolFiles()).toEqual([`${SESSION}s1.jsonl`]);
    expect(await runFlush(depsWith(client, cached(), { now: () => 2000 }))).toEqual({ kind: 'posted', trip: null });
    expect(calls[1]?.args['body']).toBe(renderDigest([late], unlabelled('s1')));
    expect(spoolFiles()).toEqual([]);
  });

  it('parks only the claimed lines of a failed batch and spools the late ones', async () => {
    await spool();
    const late: SpoolEvent = { kind: 'edit', path: 'src/late.ts' };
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
      ['mem-s1-2000', renderDigest([late], unlabelled('s1'))],
      [SENT_KEY, digest],
    ]);
    expect(spoolFiles()).toEqual([]);
  });

  it('keeps posting new turns while a parked batch keeps failing', async () => {
    await spool();
    await runFlush(depsWith(fakeClient(() => err({ kind: 'http', status: 403 })).client, cached()));
    await appendEvent(nodeFS, dataDir, 's2', KEY, { kind: 'edit', path: 'src/late.ts' });
    const { calls, client } = fakeClient(({ args }) => (args['idempotency_key'] === SENT_KEY ? err({ kind: 'http', status: 403 }) : ok({ no: 3 })));
    expect(await runFlush(depsWith(client, cached(), { sessionID: 's2', now: () => 2000 }))).toEqual({ kind: 'posted', trip: null });
    expect(calls.map((call) => call.args['idempotency_key'])).toEqual(['mem-s2-2000']);
    expect(spoolFiles()).toEqual([`${PENDING}s1-1000.jsonl`]);
  });

  it('reclaims the batch of a crashed flush and posts it under its original key', async () => {
    await spool();
    await claim(nodeFS, dataDir, 's1', KEY, () => 1000);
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
    expect(await cache.get(KEY)).toEqual({ threadID: 'T9', part: 1 });
    expect(spoolFiles()).toEqual([]);
  });

  // As the board does, create_thread answers a key it knows with the thread made then, whichever board the call names.
  it('writes to the thread of the configured board after the board was changed, and back to the first one', async () => {
    const threads = new Map<unknown, { readonly id: string; readonly board: unknown; readonly title: unknown }>();
    const { calls, client } = fakeClient(({ name, args }) => {
      if (name === 'list_threads') return ok({ threads: [...threads.values()].filter(({ board }) => board === args['board']).map(({ id, title }) => ({ id, title, state: 'open' })) });
      if (name !== 'create_thread') return ok({});
      const made = threads.get(args['idempotency_key']) ?? { id: `T-${String(args['board'])}`, board: args['board'], title: args['title'] };
      threads.set(args['idempotency_key'], made);
      return ok({ thread_id: made.id });
    });
    const flushTo = async (board: string): Promise<unknown> => {
      await spool();
      await runFlush(depsWith(client, createFileThreadCache(nodeFS, dataDir, board), { board }));
      return calls.at(-1)?.args['thread_id'];
    };
    expect([await flushTo('board-a'), await flushTo('board-b'), await flushTo('board-a')]).toEqual(['T-board-a', 'T-board-b', 'T-board-a']);
    expect(calls.filter(({ name }) => name === 'create_thread')).toHaveLength(2);
  });

  it('gets past a deleted thread that its key still names when nothing is cached', async () => {
    await spool();
    const { calls, client } = boardWithDeletedThread();
    expect(await runFlush(depsWith(client, memoryCache()))).toEqual({ kind: 'posted', trip: null });
    expect(calls.filter((call) => call.name === 'post').map((call) => call.args['thread_id'])).toEqual(['T1', 'T9']);
  });

  // An administrator moved T1 to another board: a post still reaches it, the configured board no longer lists it, and its key still answers it.
  const boardWithoutMovedThread = (refusal: string) => {
    const threads = new Map<unknown, { readonly id: string; readonly board: unknown; readonly title: unknown }>([[`mem-thread-${KEY_HASH}-1`, { id: 'T1', board: 'elsewhere', title: 'memory: o/r' }]]);
    return fakeClient(({ name, args }) => {
      if (name === 'list_threads') return ok({ threads: [...threads.values()].filter(({ board }) => board === args['board']).map(({ id, title }) => ({ id, title, state: 'open' })) });
      if (name !== 'create_thread') return args['thread_id'] === 'T1' ? err(tool(refusal)) : ok({});
      const made = threads.get(args['idempotency_key']) ?? { id: `T${threads.size + 1}`, board: args['board'], title: args['title'] };
      threads.set(args['idempotency_key'], made);
      return ok({ thread_id: made.id });
    });
  };

  it.each(['THREAD_FULL', 'THREAD_RULES_NOT_MET'])('opens a thread on the configured board past a moved one that answers %s, and posts what waited there', async (refusal) => {
    await spool();
    await spool(events, { ...meta, sessionID: 's2' });
    const cache = cached();
    const { calls, client } = boardWithoutMovedThread(refusal);
    expect(await runFlush(depsWith(client, cache))).toEqual({ kind: 'posted', trip: null });
    expect(await runFlush(depsWith(client, cache, { sessionID: 's2' }))).toEqual({ kind: 'posted', trip: null });
    expect(calls.map((call) => [call.name, call.args['thread_id'] ?? call.args['idempotency_key'] ?? null])).toEqual([
      ['post', 'T1'],
      ['list_threads', null],
      ['create_thread', `mem-thread-${KEY_HASH}-1-${sha16('T1')}`],
      ['post', 'T2'],
      ['post', 'T2'],
    ]);
    expect(calls[2]?.args).toMatchObject({ board: 'agent-memory', title: 'memory: o/r' });
    expect(await cache.get(KEY)).toEqual({ threadID: 'T2', part: 1 });
    expect(spoolFiles()).toEqual([]);
  });

  it('gets past a moved full thread that its key still names when nothing is cached', async () => {
    await spool();
    const { calls, client } = boardWithoutMovedThread('THREAD_FULL');
    expect(await runFlush(depsWith(client, memoryCache()))).toEqual({ kind: 'posted', trip: null });
    expect(calls.filter((call) => call.name === 'post').map((call) => call.args['thread_id'])).toEqual(['T1', 'T2']);
  });

  it('gets past a second moved thread that the usual key of the next part names', async () => {
    await spool();
    const refused = new Set<unknown>(['T1', 'T2']);
    const { calls, client } = fakeClient(({ name, args }) => {
      if (name === 'list_threads') return ok({ threads: [{ id: 'T1', title: 'memory: o/r', state: 'full' }] });
      if (name === 'create_thread') return ok({ thread_id: args['idempotency_key'] === `mem-thread-${KEY_HASH}-2` ? 'T2' : 'T3' });
      return refused.has(args['thread_id']) ? err(tool('THREAD_FULL')) : ok({});
    });
    expect(await runFlush(depsWith(client, cached()))).toEqual({ kind: 'posted', trip: null });
    expect(calls.filter((call) => call.name === 'create_thread').map((call) => call.args['idempotency_key'])).toEqual([`mem-thread-${KEY_HASH}-2`, `mem-thread-${KEY_HASH}-2-${sha16('T2')}`]);
    expect(calls.at(-1)?.args['thread_id']).toBe('T3');
  });

  it('opens one thread when two flushes meet the moved full thread at once', async () => {
    await spool();
    await spool(events, { ...meta, sessionID: 's2' });
    const { calls, client } = boardWithoutMovedThread('THREAD_FULL');
    const outcomes = await Promise.all([runFlush(depsWith(client, cached())), runFlush(depsWith(client, cached(), { sessionID: 's2' }))]);
    expect(outcomes).toEqual([
      { kind: 'posted', trip: null },
      { kind: 'posted', trip: null },
    ]);
    expect(calls.filter((call) => call.name === 'post').map((call) => call.args['thread_id'])).toEqual(['T1', 'T1', 'T2', 'T2']);
    expect(new Set(calls.filter((call) => call.name === 'create_thread').map((call) => call.args['idempotency_key']))).toEqual(new Set([`mem-thread-${KEY_HASH}-1-${sha16('T1')}`]));
  });

  it('opens the next part past an archived thread', async () => {
    await spool();
    const { calls, client } = fakeClient(({ name, args }) => {
      if (name === 'list_threads') return ok({ threads: [{ id: 'T1', title: 'memory: o/r', state: 'archived' }] });
      if (name === 'create_thread') return ok({ thread_id: 'T2' });
      return args['thread_id'] === 'T1' ? err(tool('THREAD_ARCHIVED')) : ok({});
    });
    expect(await runFlush(depsWith(client, cached()))).toEqual({ kind: 'posted', trip: null });
    expect(calls[2]?.args).toMatchObject({ title: 'memory: o/r Part2', idempotency_key: `mem-thread-${KEY_HASH}-2` });
    expect(calls[3]?.args['thread_id']).toBe('T2');
  });

  describe('with a summarizer', () => {
    const runReturning = (result: Result<string, RunError>) => {
      const inputs: string[] = [];
      const run: Summarizer = async (material) => {
        inputs.push(material);
        return result;
      };
      return { inputs, run };
    };

    const parts = digestOf(events, meta);
    const withProse = (prose: string): string => (parts === null ? '' : bodyOf(parts, prose));

    it('summarizes the whole material and puts the redacted summary in front of the file names and the footer', async () => {
      await spool();
      const { inputs, run } = runReturning(ok('**依頼**: 直した ghp_abcdefghijklmnopqrstuvwxyz0123456789'));
      const { calls, client } = fakeClient(() => ok({}));
      await runFlush(depsWith(client, cached(), { summarizer: 'claude', summarize: run }));
      expect(inputs).toHaveLength(1);
      expect(inputs).toEqual([parts?.material]);
      expect(parts?.material).toContain('**変更**: `a.ts`');
      expect(calls[0]?.args['body']).toBe(withProse('**依頼**: 直した [redacted]'));
    });

    it('writes the home directory in the summary as ~', async () => {
      await spool();
      const { run } = runReturning(ok('**結果**: /home/u/a.ts'));
      const { calls, client } = fakeClient(() => ok({}));
      await runFlush(depsWith(client, cached(), { summarizer: 'claude', summarize: run }));
      expect(calls[0]?.args['body']).toBe(withProse('**結果**: ~/a.ts'));
    });

    it('closes a code block the summary leaves open', async () => {
      await spool();
      const { run } = runReturning(ok('**結果**:\n```ts\nx'));
      const { calls, client } = fakeClient(() => ok({}));
      await runFlush(depsWith(client, cached(), { summarizer: 'claude', summarize: run }));
      expect(calls[0]?.args['body']).toBe(withProse('**結果**:\n```ts\nx\n```'));
    });

    it('does not summarize a turn with no 依頼 or 結果, and posts its file names', async () => {
      await spool([{ kind: 'edit', path: 'a.ts' }]);
      const { inputs, run } = runReturning(ok('要約'));
      const { calls, client } = fakeClient(() => ok({}));
      await runFlush(depsWith(client, cached(), { summarizer: 'claude', summarize: run }));
      expect(inputs).toEqual([]);
      expect(calls[0]?.args['body']).toBe(renderDigest([{ kind: 'edit', path: 'a.ts' }], meta));
    });

    it('falls back to the digest when the summarizer fails', async () => {
      await spool();
      const { run } = runReturning(err({ kind: 'timeout' }));
      const { calls, client } = fakeClient(() => ok({}));
      await runFlush(depsWith(client, cached(), { summarizer: 'claude', summarize: run }));
      expect(calls).toEqual([postCall()]);
    });

    it('does not summarize an empty turn', async () => {
      await spool([{ kind: 'tool', name: 'Read' }]);
      const { inputs, run } = runReturning(ok('要約'));
      const { client } = fakeClient(() => ok({}));
      expect(await runFlush(depsWith(client, cached(), { summarizer: 'claude', summarize: run }))).toEqual({ kind: 'empty' });
      expect(inputs).toEqual([]);
    });
  });

  describe('a long request', () => {
    const asked = `見回りをしてください。${'いつもと違う点だけを報告します。'.repeat(10)}`;
    const turn = (answer: string, request = asked): readonly SpoolEvent[] => [
      { kind: 'prompt', text: request },
      { kind: 'last', text: answer },
    ];
    const bodies = (calls: readonly Call[]): readonly unknown[] => calls.filter(({ name }) => name === 'post').map(({ args }) => args['body']);
    const whole = (answer: string): string => renderDigest(turn(answer), meta) ?? '';
    const short = (answer: string, no: number): string => {
      const digest = digestOf(turn(answer), meta);
      return digest === null ? '' : bodyOf(digest, repeatingProse(digest, { request: asked, no }));
    };
    const flushTurn = async (items: readonly SpoolEvent[], client: MCPClient, overrides: Partial<FlushDeps> = {}): Promise<unknown> => {
      await spool(items);
      return runFlush(depsWith(client, cached(), overrides));
    };

    it('is written whole once, and later records name that post', async () => {
      const numbers = [263, 307, 340].values();
      const { calls, client } = fakeClient(() => ok({ no: numbers.next().value }));

      await flushTurn(turn('異常なし 1'), client);
      await flushTurn(turn('異常なし 2'), client);
      await flushTurn(turn('異常なし 3'), client);

      expect(bodies(calls)).toEqual([whole('異常なし 1'), short('異常なし 2', 263), short('異常なし 3', 263)]);
      expect(short('異常なし 2', 263).length).toBeLessThan(whole('異常なし 2').length);
    });

    it('is written whole while no post is known to hold it', async () => {
      const replies = [err(tool('FORBIDDEN')), ok({ trip: 'tripTRIP01' }), ok({ no: 5 })].values();
      const { calls, client } = fakeClient(() => replies.next().value ?? ok({ no: 9 }));

      await flushTurn(turn('a'), client);
      await runFlush(depsWith(client, cached()));
      expect(existsSync(join(dataDir, 'requests.json'))).toBe(false);
      await flushTurn(turn('b'), client);
      await flushTurn(turn('c'), client);

      expect(bodies(calls)).toEqual([whole('a'), whole('a'), whole('b'), short('c', 5)]);
    });

    it('is written whole again in the next part, whose readers cannot see the first', async () => {
      const { calls, client } = fakeClient(({ name, args }) => {
        if (name === 'list_threads') return ok({ threads: [{ id: 'T1', title: 'memory: o/r', state: 'full' }] });
        if (name === 'create_thread') return ok({ thread_id: 'T2' });
        return args['thread_id'] === 'T1' && calls.length > 1 ? err(tool('THREAD_FULL')) : ok({ no: 4 });
      });

      await flushTurn(turn('a'), client);
      await flushTurn(turn('b'), client);

      expect(bodies(calls)).toEqual([whole('a'), short('b', 4), whole('b')]);
    });

    it('is noted before the flush ends: the process may exit then', async () => {
      const slow: FlushDeps['fs'] = {
        ...nodeFS,
        rename: async (from, to) => {
          await new Promise((resolve) => setTimeout(resolve, 20));
          return nodeFS.rename(from, to);
        },
      };

      await flushTurn(turn('a'), fakeClient(() => ok({ no: 4 })).client, { fs: slow });

      expect(existsSync(join(dataDir, 'requests.json'))).toBe(true);
    });

    it('is written whole after a duplicate answer: that post may hold another body', async () => {
      const replies = [ok({ no: 1, duplicate: true }), ok({ no: 2, duplicate: false })].values();
      const { calls, client } = fakeClient(() => replies.next().value ?? ok({ no: 3 }));

      for (const answer of ['a', 'b', 'c']) await flushTurn(turn(answer), client);

      expect(bodies(calls)).toEqual([whole('a'), whole('b'), short('c', 2)]);
    });

    it('stays known while it is in use, however many other requests come between', async () => {
      const { calls, client } = fakeClient((_call, index) => ok({ no: index + 1 }));

      await flushTurn(turn('a'), client);
      for (const n of Array.from({ length: MAX_NOTES + 1 }, (_, index) => index)) {
        await flushTurn(turn('x', `${n}${'別の依頼です。'.repeat(20)}`), client);
        await flushTurn(turn('b'), client);
      }

      expect(bodies(calls).filter((body) => body === short('b', 1))).toHaveLength(MAX_NOTES + 1);
    });

    it('is left to the summary when there is one, and shortened when the summarizer fails', async () => {
      const { calls, client } = fakeClient(() => ok({ no: 4 }));
      const summaries = [ok('**依頼**: 要約')].values();
      const summarize: Summarizer = async () => summaries.next().value ?? err({ kind: 'timeout' });

      for (const answer of ['a', 'b', 'c']) await flushTurn(turn(answer), client, { summarizer: 'claude', summarize });

      expect(bodies(calls)[0]).toContain('要約');
      expect(bodies(calls).slice(1)).toEqual([whole('b'), short('c', 4)]);
    });

    it('is written whole when it is short enough', async () => {
      const { calls, client } = fakeClient(() => ok({ no: 4 }));

      await flushTurn(turn('a', '直して'), client);
      await flushTurn(turn('b', '直して'), client);

      expect(bodies(calls)[1]).toBe(renderDigest(turn('b', '直して'), meta));
      expect(existsSync(join(dataDir, 'requests.json'))).toBe(false);
    });
  });
});
