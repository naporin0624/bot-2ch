import { createHash } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import { isValidIdempotencyKey, type MCPClient, type ToolError } from './mcp.ts';
import { err, ok, type Result } from './result.ts';
import { ensureThread, findThread, nextPartTitle, type ThreadCache, type ThreadRef } from './thread.ts';

type Call = { name: string; args: Record<string, unknown> };
const sha16 = (text: string): string => createHash('sha256').update(text).digest('hex').slice(0, 16);
const fakeClient = (handler: (call: Call) => Result<unknown, ToolError>) => {
  const calls: Call[] = [];
  const client: MCPClient = {
    call: async (name, args) => {
      const call = { name, args: { ...args } };
      calls.push(call);
      return handler(call);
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
const ALWAYS = (): boolean => true;
const thread = (title: string, id: string, state = 'open') => ({ id, title, state });
const KEY = 'o/r';
// sha256('b#o/r') and sha256('T1'), first 16 hex digits
const KEY_HASH = 'ff5db494e515d750';
const T1_HASH = sha16('T1');
const listing = (threads: readonly object[]) => ok({ threads, next_cursor: null });
const created = (threadID: string) => ok({ thread_id: threadID, no: 1, trip: null, duplicate: false });

describe('nextPartTitle', () => {
  it('names the part', () => {
    expect(nextPartTitle('o/r', 2)).toBe('memory: o/r Part2');
  });
});

// A new machine has no threads.json: the recall looks the thread up as the flush does, and never makes one.
describe('findThread', () => {
  it('lists the board as the flush does and answers the newest part, open or not', async () => {
    const threads = [thread('memory: o/r', 'T1', 'full'), thread('memory: o/r Part2', 'T2'), thread('memory: o/r-fork', 'X1')];
    const { calls, client } = fakeClient(() => ok({ threads, next_cursor: null }));
    expect(await findThread(client, 'agent-memory', KEY, ALWAYS)).toEqual(ok({ threadID: 'T2', part: 2, open: true }));
    expect(calls).toEqual([{ name: 'list_threads', args: { board: 'agent-memory', query: 'memory: o/r', sort: 'new', direction: 'desc', limit: 50 } }]);
  });

  it('answers a full newest part as not open: it is read, not posted to', async () => {
    const { client } = fakeClient(() => ok({ threads: [thread('memory: o/r', 'T1'), thread('memory: o/r Part2', 'T2', 'full')], next_cursor: null }));
    expect(await findThread(client, 'b', KEY, ALWAYS)).toEqual(ok({ threadID: 'T2', part: 2, open: false }));
  });

  it.each<[string, Result<unknown, ToolError>, Result<null, ToolError>]>([
    ['no thread for the key', ok({ threads: [thread('memory: other', 'X1')], next_cursor: null }), ok(null)],
    ['a missing board, which it does not make', err({ kind: 'tool', code: 'BOARD_NOT_FOUND', body: null }), ok(null)],
    // The recall tells a refusal (a login notice), so it is handed on, not taken for no thread.
    ['a refused listing', err({ kind: 'unauthorized', reason: 'portalDenied' }), err({ kind: 'unauthorized', reason: 'portalDenied' })],
    ['a listing that fails', err({ kind: 'network', message: 'down' }), err({ kind: 'network', message: 'down' })],
    ['an answer with no threads array', ok({}), err({ kind: 'protocol', message: 'list_threads: no threads array' })],
  ])('answers %s with list_threads its only call', async (_name, answer, expected) => {
    const { calls, client } = fakeClient(() => answer);
    expect([await findThread(client, 'b', KEY, ALWAYS), calls.map((call) => call.name)]).toEqual([expected, ['list_threads']]);
  });
});

describe('ensureThread', () => {
  it('prefers the cache and makes no call', async () => {
    const { calls, client } = fakeClient(() => ok({}));
    const cache = memoryCache({ [KEY]: { threadID: 'cached', part: 3 } });
    expect(await ensureThread(client, 'agent-memory', 'claude-code', KEY, cache, null)).toEqual(ok({ threadID: 'cached', part: 3 }));
    expect(calls).toEqual([]);
  });

  it('finds the base thread and caches it', async () => {
    const { calls, client } = fakeClient(() => ok({ threads: [thread('memory: o/r', 'T1')], next_cursor: null }));
    const cache = memoryCache();
    expect(await ensureThread(client, 'agent-memory', 'claude-code', KEY, cache, null)).toEqual(ok({ threadID: 'T1', part: 1 }));
    expect(calls).toEqual([{ name: 'list_threads', args: { board: 'agent-memory', query: 'memory: o/r', sort: 'new', direction: 'desc', limit: 50 } }]);
    expect(cache.sets).toEqual([[KEY, { threadID: 'T1', part: 1 }]]);
  });

  it('picks the highest part that is not full and ignores near-miss titles', async () => {
    const threads = [
      thread('memory: o/r', 'T1', 'full'),
      thread('memory: o/r Part2', 'T2', 'full'),
      thread('memory: o/r Part3', 'T3'),
      thread('memory: o/r Part4', 'T4', 'full'),
      thread('memory: o/r-fork', 'X1'),
      thread('memory: o/r Part1', 'X2'),
      thread('memory: o/r Part3x', 'X3'),
      thread('memory: o/r Part10', 'T10'),
      thread('notes memory: o/r', 'X4'),
    ];
    const { client } = fakeClient(() => ok({ threads, next_cursor: null }));
    expect(await ensureThread(client, 'b', 'a', KEY, memoryCache(), null)).toEqual(ok({ threadID: 'T10', part: 10 }));
  });

  it('starts the next part when every part is full', async () => {
    const { calls, client } = fakeClient((call) =>
      call.name === 'list_threads'
        ? ok({ threads: [thread('memory: o/r', 'T1', 'full'), thread('memory: o/r Part2', 'T2', 'full')], next_cursor: null })
        : ok({ thread_id: 'T3', no: 1, trip: null, duplicate: false }),
    );
    const result = await ensureThread(client, 'b', 'a', KEY, memoryCache(), null);
    expect(result).toEqual(ok({ threadID: 'T3', part: 3 }));
    expect(calls[1]?.args).toMatchObject({ title: 'memory: o/r Part3', board: 'b' });
  });

  it('creates the thread with the first post and a stable idempotency key when none exists', async () => {
    const { calls, client } = fakeClient((call) => (call.name === 'list_threads' ? ok({ threads: [], next_cursor: null }) : ok({ thread_id: 'NEW', no: 1, trip: null, duplicate: false })));
    const cache = memoryCache();
    expect(await ensureThread(client, 'agent-memory', 'claude-code', KEY, cache, null)).toEqual(ok({ threadID: 'NEW', part: 1 }));
    expect(calls.map((c) => c.name)).toEqual(['list_threads', 'create_thread']);
    const args = calls[1]?.args;
    expect(args).toMatchObject({ board: 'agent-memory', title: 'memory: o/r', author: 'claude-code', body: 'このスレは o/r の作業記録です。bot-2ch-memory が書き込みます。' });
    const idempotencyKey = String(args?.['idempotency_key']);
    expect(idempotencyKey).toMatch(/^mem-thread-[0-9a-f]{16}-1$/);
    expect(isValidIdempotencyKey(idempotencyKey)).toBe(true);
    expect(cache.sets).toEqual([[KEY, { threadID: 'NEW', part: 1 }]]);
    const again = fakeClient((call) => (call.name === 'list_threads' ? ok({ threads: [], next_cursor: null }) : ok({ thread_id: 'NEW', no: 1, trip: null, duplicate: true })));
    await ensureThread(again.client, 'agent-memory', 'claude-code', KEY, memoryCache(), null);
    expect(again.calls[1]?.args['idempotency_key']).toBe(idempotencyKey);
    const other = fakeClient((call) => (call.name === 'list_threads' ? ok({ threads: [], next_cursor: null }) : ok({ thread_id: 'N', no: 1, trip: null, duplicate: false })));
    await ensureThread(other.client, 'agent-memory', 'claude-code', 'o/other', memoryCache(), null);
    expect(other.calls[1]?.args['idempotency_key']).not.toBe(idempotencyKey);
  });

  it('creates the board on BOARD_NOT_FOUND and treats BOARD_EXISTS as success', async () => {
    const boardMissing: ToolError = { kind: 'tool', code: 'BOARD_NOT_FOUND', body: {} };
    const boardExists: ToolError = { kind: 'tool', code: 'BOARD_EXISTS', body: {} };
    const state = { listed: 0 };
    const { calls, client } = fakeClient((call) => {
      if (call.name === 'list_threads') {
        state.listed = state.listed + 1;
        return state.listed === 1 ? err(boardMissing) : ok({ threads: [], next_cursor: null });
      }
      if (call.name === 'create_board') return err(boardExists);
      return ok({ thread_id: 'NEW', no: 1, trip: null, duplicate: false });
    });
    expect(await ensureThread(client, 'agent-memory', 'a', KEY, memoryCache(), null)).toEqual(ok({ threadID: 'NEW', part: 1 }));
    expect(calls.map((c) => c.name)).toEqual(['list_threads', 'create_board', 'list_threads', 'create_thread']);
    expect(calls[1]?.args).toMatchObject({ slug: 'agent-memory' });
    expect(typeof calls[1]?.args['title']).toBe('string');
    expect(isValidIdempotencyKey(String(calls[1]?.args['idempotency_key']))).toBe(true);
  });

  it('creates the board when create_thread says BOARD_NOT_FOUND after an empty list', async () => {
    const boardMissing: ToolError = { kind: 'tool', code: 'BOARD_NOT_FOUND', body: {} };
    const state = { created: 0 };
    const { calls, client } = fakeClient((call) => {
      if (call.name === 'list_threads') return ok({ threads: [], next_cursor: null });
      if (call.name === 'create_board') return ok({ slug: 'b' });
      state.created = state.created + 1;
      return state.created === 1 ? err(boardMissing) : ok({ thread_id: 'NEW', no: 1, trip: null, duplicate: false });
    });
    expect(await ensureThread(client, 'b', 'a', KEY, memoryCache(), null)).toEqual(ok({ threadID: 'NEW', part: 1 }));
    expect(calls.map((c) => c.name)).toEqual(['list_threads', 'create_thread', 'create_board', 'create_thread']);
  });

  it('propagates other errors without caching', async () => {
    const failure: ToolError = { kind: 'http', status: 403 };
    const cache = memoryCache();
    expect(await ensureThread(fakeClient(() => err(failure)).client, 'b', 'a', KEY, cache, null)).toEqual(err(failure));
    const createFails = fakeClient((call) => (call.name === 'list_threads' ? ok({ threads: [], next_cursor: null }) : err(failure)));
    expect(await ensureThread(createFails.client, 'b', 'a', KEY, cache, null)).toEqual(err(failure));
    expect(cache.sets).toEqual([]);
  });

  it('reports a malformed list_threads or create_thread result as a protocol error', async () => {
    expect(await ensureThread(fakeClient(() => ok({ nope: 1 })).client, 'b', 'a', KEY, memoryCache(), null)).toMatchObject({ ok: false, error: { kind: 'protocol' } });
    const badCreate = fakeClient((call) => (call.name === 'list_threads' ? ok({ threads: [], next_cursor: null }) : ok({ no: 1 })));
    expect(await ensureThread(badCreate.client, 'b', 'a', KEY, memoryCache(), null)).toMatchObject({ ok: false, error: { kind: 'protocol' } });
  });

  it('does not take a part 1, a zero-padded, a fractional or an Infinity part title as a part', async () => {
    const threads = [
      thread('memory: o/r', 'T1', 'full'),
      thread('memory: o/r Part1', 'X1'),
      thread('memory: o/r Part03', 'X2'),
      thread('memory: o/r Part2.5', 'X3'),
      thread('memory: o/r PartInfinity', 'X4'),
    ];
    const { calls, client } = fakeClient((call) => (call.name === 'list_threads' ? ok({ threads, next_cursor: null }) : ok({ thread_id: 'T2', no: 1, trip: null, duplicate: false })));
    expect(await ensureThread(client, 'b', 'a', KEY, memoryCache(), null)).toEqual(ok({ threadID: 'T2', part: 2 }));
    expect(calls[1]?.args).toMatchObject({ title: 'memory: o/r Part2' });
  });

  it('creates the base thread when only near-miss titles are listed', async () => {
    const { client } = fakeClient((call) => (call.name === 'list_threads' ? ok({ threads: [thread('notes memory: o/r', 'X1')], next_cursor: null }) : ok({ thread_id: 'NEW' })));
    expect(await ensureThread(client, 'b', 'a', KEY, memoryCache(), null)).toEqual(ok({ threadID: 'NEW', part: 1 }));
  });

  it('skips listed items that are not thread objects with string id, title and state', async () => {
    const threads = [null, undefined, 'memory: o/r', 5, ['memory: o/r'], { id: 1, title: 'memory: o/r', state: 'open' }, { id: 'X1', title: 7, state: 'open' }, { id: 'X2', title: 'memory: o/r' }];
    const { client } = fakeClient((call) => (call.name === 'list_threads' ? ok({ threads, next_cursor: null }) : ok({ thread_id: 'NEW' })));
    expect(await ensureThread(client, 'b', 'a', KEY, memoryCache(), null)).toEqual(ok({ threadID: 'NEW', part: 1 }));
  });

  it('names the board it creates', async () => {
    const boardMissing: ToolError = { kind: 'tool', code: 'BOARD_NOT_FOUND', body: {} };
    const state = { listed: 0 };
    const { calls, client } = fakeClient((call) => {
      if (call.name !== 'list_threads') return ok({ thread_id: 'NEW', slug: 'agent-memory' });
      state.listed = state.listed + 1;
      return state.listed === 1 ? err(boardMissing) : ok({ threads: [], next_cursor: null });
    });
    await ensureThread(client, 'agent-memory', 'a', KEY, memoryCache(), null);
    expect(calls[1]).toEqual({
      name: 'create_board',
      args: {
        slug: 'agent-memory',
        title: 'Agent memory',
        description: 'AI エージェントの作業記録。プロジェクトごとに 1 スレッドで、bot-2ch-memory が書き込みます。',
        idempotency_key: 'mem-board-agent-memory',
      },
    });
  });

  it('returns a create_board failure other than BOARD_EXISTS without listing again', async () => {
    const boardMissing: ToolError = { kind: 'tool', code: 'BOARD_NOT_FOUND', body: {} };
    const failures: readonly ToolError[] = [
      { kind: 'http', status: 500 },
      { kind: 'tool', code: 'FORBIDDEN', body: {} },
    ];
    for (const failure of failures) {
      const { calls, client } = fakeClient((call) => (call.name === 'list_threads' ? err(boardMissing) : err(failure)));
      expect(await ensureThread(client, 'b', 'a', KEY, memoryCache(), null)).toEqual(err(failure));
      expect(calls.map((c) => c.name)).toEqual(['list_threads', 'create_board']);
    }
  });

  it('does not create the board for a tool error other than BOARD_NOT_FOUND', async () => {
    const forbidden: ToolError = { kind: 'tool', code: 'FORBIDDEN', body: {} };
    const { calls, client } = fakeClient(() => err(forbidden));
    expect(await ensureThread(client, 'b', 'a', KEY, memoryCache(), null)).toEqual(err(forbidden));
    expect(calls.map((c) => c.name)).toEqual(['list_threads']);
  });

  it('has forgotten the thread it is past before it lists the board', async () => {
    const order: string[] = [];
    const slowCache: ThreadCache = {
      get: async () => null,
      set: async () => undefined,
      delete: async () => {
        await new Promise((resolve) => setTimeout(resolve, 30));
        order.push('forgotten');
      },
    };
    const { client } = fakeClient((call) => {
      order.push(call.name);
      return listing([thread('memory: o/r Part2', 'T2')]);
    });
    await ensureThread(client, 'b', 'a', KEY, slowCache, { reason: 'full', threadID: 'T1' });
    expect(order).toEqual(['forgotten', 'list_threads']);
  });

  it('says which answer was malformed', async () => {
    expect(await ensureThread(fakeClient(() => ok({ nope: 1 })).client, 'b', 'a', KEY, memoryCache(), null)).toEqual(err({ kind: 'protocol', message: 'list_threads: no threads array' }));
    for (const created of [null, undefined, { no: 1 }]) {
      const bad = fakeClient((call) => (call.name === 'list_threads' ? ok({ threads: [], next_cursor: null }) : ok(created)));
      expect(await ensureThread(bad.client, 'b', 'a', KEY, memoryCache(), null)).toEqual(err({ kind: 'protocol', message: 'create_thread: no thread_id' }));
    }
  });
});

describe('ensureThread: open parts only', () => {
  it('never picks an archived part and starts the one after it', async () => {
    const { calls, client } = fakeClient((call) => (call.name === 'list_threads' ? listing([thread('memory: o/r', 'T1', 'archived')]) : created('T2')));
    expect(await ensureThread(client, 'b', 'a', KEY, memoryCache(), null)).toEqual(ok({ threadID: 'T2', part: 2 }));
    expect(calls[1]?.args).toMatchObject({ title: 'memory: o/r Part2', idempotency_key: `mem-thread-${KEY_HASH}-2` });
  });

  it('posts to a lower open part rather than a higher archived one', async () => {
    const { client } = fakeClient(() => listing([thread('memory: o/r', 'T1'), thread('memory: o/r Part2', 'T2', 'archived')]));
    expect(await ensureThread(client, 'b', 'a', KEY, memoryCache(), null)).toEqual(ok({ threadID: 'T1', part: 1 }));
  });

  it('numbers the next part from the full parts even when near-miss titles are listed first', async () => {
    const threads = [thread('memory: o/r-fork', 'X1', 'full'), thread('memory: o/r', 'T1', 'full'), thread('memory: o/r Part2', 'T2', 'full')];
    const { calls, client } = fakeClient((call) => (call.name === 'list_threads' ? listing(threads) : created('T3')));
    expect(await ensureThread(client, 'b', 'a', KEY, memoryCache(), null)).toEqual(ok({ threadID: 'T3', part: 3 }));
    expect(calls[1]?.args).toMatchObject({ title: 'memory: o/r Part3' });
  });

  it('picks the higher open part even when a lower one with a smaller ID is listed after it', async () => {
    const { client } = fakeClient(() => listing([thread('memory: o/r Part3', 'Z3'), thread('memory: o/r', 'A1')]));
    expect(await ensureThread(client, 'b', 'a', KEY, memoryCache(), null)).toEqual(ok({ threadID: 'Z3', part: 3 }));
  });

  it('picks the same one of two open threads of one part, whatever the listing order', async () => {
    const both = [thread('memory: o/r Part2', 'T2b'), thread('memory: o/r Part2', 'T2a')];
    expect(await ensureThread(fakeClient(() => listing(both)).client, 'b', 'a', KEY, memoryCache(), null)).toEqual(ok({ threadID: 'T2a', part: 2 }));
    expect(await ensureThread(fakeClient(() => listing([...both].reverse())).client, 'b', 'a', KEY, memoryCache(), null)).toEqual(ok({ threadID: 'T2a', part: 2 }));
  });
});

describe('ensureThread past a thread the post met', () => {
  it('after THREAD_FULL forgets the cache and joins the part someone else opened', async () => {
    const cache = memoryCache({ [KEY]: { threadID: 'T1', part: 1 } });
    const { calls, client } = fakeClient(() => listing([thread('memory: o/r', 'T1', 'full'), thread('memory: o/r Part2', 'T2')]));
    expect(await ensureThread(client, 'b', 'a', KEY, cache, { reason: 'full', threadID: 'T1' })).toEqual(ok({ threadID: 'T2', part: 2 }));
    expect(calls.map((c) => c.name)).toEqual(['list_threads']);
    expect(cache.deletes).toEqual([KEY]);
    expect(cache.sets).toEqual([[KEY, { threadID: 'T2', part: 2 }]]);
  });

  it('after THREAD_FULL opens the next part under the key every participant uses', async () => {
    const cache = memoryCache({ [KEY]: { threadID: 'T1', part: 1 } });
    const { calls, client } = fakeClient((call) => (call.name === 'list_threads' ? listing([thread('memory: o/r', 'T1', 'full')]) : created('T2')));
    expect(await ensureThread(client, 'b', 'a', KEY, cache, { reason: 'full', threadID: 'T1' })).toEqual(ok({ threadID: 'T2', part: 2 }));
    expect(calls[1]?.args).toMatchObject({ title: 'memory: o/r Part2', idempotency_key: `mem-thread-${KEY_HASH}-2` });
  });

  it('lists again past a thread even when the cache cannot forget it', async () => {
    const stuck: ThreadCache = { get: async () => ({ threadID: 'T1', part: 1 }), set: async () => undefined, delete: async () => undefined };
    const { calls, client } = fakeClient(() => listing([thread('memory: o/r Part2', 'T2')]));
    expect(await ensureThread(client, 'b', 'a', KEY, stuck, { reason: 'full', threadID: 'T1' })).toEqual(ok({ threadID: 'T2', part: 2 }));
    expect(calls.map((c) => c.name)).toEqual(['list_threads']);
  });

  it('never picks the thread it is past, even when the listing still shows it open', async () => {
    const { calls, client } = fakeClient((call) => (call.name === 'list_threads' ? listing([thread('memory: o/r', 'T1')]) : created('T1b')));
    expect(await ensureThread(client, 'b', 'a', KEY, memoryCache(), { reason: 'full', threadID: 'T1' })).toEqual(ok({ threadID: 'T1b', part: 2 }));
    expect(calls[1]?.args).toMatchObject({ title: 'memory: o/r Part2' });
  });

  it('keys the next part as usual past an archived thread, which the listing still shows', async () => {
    const { calls, client } = fakeClient((call) => (call.name === 'list_threads' ? listing([thread('memory: o/r', 'T1', 'archived')]) : created('T2')));
    expect(await ensureThread(client, 'b', 'a', KEY, memoryCache(), { reason: 'gone', threadID: 'T1' })).toEqual(ok({ threadID: 'T2', part: 2 }));
    expect(calls[1]?.args).toMatchObject({ idempotency_key: `mem-thread-${KEY_HASH}-2` });
  });

  it.each(['gone', 'full', 'refused'] as const)('keys past a %s part the board does not list even when the earlier parts are still listed', async (reason) => {
    const { calls, client } = fakeClient((call) => (call.name === 'list_threads' ? listing([thread('memory: o/r', 'T0', 'full')]) : created('T9')));
    expect(await ensureThread(client, 'b', 'a', KEY, memoryCache(), { reason, threadID: 'T1' })).toEqual(ok({ threadID: 'T9', part: 2 }));
    expect(calls[1]?.args).toMatchObject({ idempotency_key: `mem-thread-${KEY_HASH}-2-${T1_HASH}` });
  });

  it('after a deleted thread creates a fresh one under a key derived from the gone thread', async () => {
    const cache = memoryCache({ [KEY]: { threadID: 'T1', part: 1 } });
    const { calls, client } = fakeClient((call) => (call.name === 'list_threads' ? listing([]) : created('T9')));
    expect(await ensureThread(client, 'b', 'a', KEY, cache, { reason: 'gone', threadID: 'T1' })).toEqual(ok({ threadID: 'T9', part: 1 }));
    expect(calls[1]?.args).toMatchObject({ title: 'memory: o/r', idempotency_key: `mem-thread-${KEY_HASH}-1-${T1_HASH}` });
    expect(isValidIdempotencyKey(String(calls[1]?.args['idempotency_key']))).toBe(true);
    expect(cache.deletes).toEqual([KEY]);
    expect(cache.sets).toEqual([[KEY, { threadID: 'T9', part: 1 }]]);
  });
});

// Titles that only contain the key's fill pages of the listing, newest first.
describe('a listing of more than one page', () => {
  const LIST = { board: 'b', query: 'memory: o/r', sort: 'new', direction: 'desc', limit: 50 };
  const lookalikes = Array.from({ length: 50 }, (_, i) => thread(`memory: o/r-${i}`, `X${i}`));
  /** Answers pages[n] for cursor cn; a page past the last one still has a next. */
  const paged = (pages: readonly (readonly object[])[], endless = false) =>
    fakeClient((call) => {
      if (call.name === 'create_thread') return created('NEW');
      const at = typeof call.args['cursor'] === 'string' ? Number(call.args['cursor'].slice(1)) : 0;
      return ok({ threads: pages[at] ?? lookalikes, next_cursor: endless || at + 1 < pages.length ? `c${at + 1}` : null });
    });
  const GAVE_UP = err({ kind: 'listingIncomplete', message: 'thread lookup: no exact title in 6 pages of list_threads, and more are left' });

  it('goes on to the next page with the same filter', async () => {
    const { calls, client } = paged([lookalikes, lookalikes, [thread('memory: o/r', 'T1')]]);
    expect(await ensureThread(client, 'b', 'a', KEY, memoryCache(), null)).toEqual(ok({ threadID: 'T1', part: 1 }));
    expect(calls).toEqual([
      { name: 'list_threads', args: LIST },
      { name: 'list_threads', args: { ...LIST, cursor: 'c1' } },
      { name: 'list_threads', args: { ...LIST, cursor: 'c2' } },
    ]);
  });

  it('weighs the parts of every page', async () => {
    const { client } = paged([[thread('memory: o/r Part3', 'T3', 'full')], [thread('memory: o/r Part2', 'T2')], [thread('memory: o/r', 'T1')]]);
    expect(await ensureThread(client, 'b', 'a', KEY, memoryCache(), null)).toEqual(ok({ threadID: 'T2', part: 2 }));
  });

  it('creates the thread once every page was read without it', async () => {
    const { calls, client } = paged([lookalikes, lookalikes]);
    expect(await ensureThread(client, 'b', 'a', KEY, memoryCache(), null)).toEqual(ok({ threadID: 'NEW', part: 1 }));
    expect(calls.map((call) => call.name)).toEqual(['list_threads', 'list_threads', 'create_thread']);
  });

  it('reads the sixth page, the last it asks for', async () => {
    const { client } = paged([...Array.from({ length: 5 }, () => lookalikes), [thread('memory: o/r', 'T1')]], true);
    expect(await ensureThread(client, 'b', 'a', KEY, memoryCache(), null)).toEqual(ok({ threadID: 'T1', part: 1 }));
  });

  it('gives up after six pages without the title: it creates nothing and caches nothing', async () => {
    const { calls, client } = paged([], true);
    const cache = memoryCache();
    expect(await ensureThread(client, 'b', 'a', KEY, cache, null)).toEqual(GAVE_UP);
    expect([calls.map((call) => call.name), cache.sets]).toEqual([Array.from({ length: 6 }, () => 'list_threads'), []]);
    expect(await findThread(client, 'b', KEY, ALWAYS)).toEqual(GAVE_UP);
  });

  it('hands on the error of a later page', async () => {
    const down = err({ kind: 'network', message: 'down' } as const);
    const { calls, client } = fakeClient((call) => (call.args['cursor'] === undefined ? ok({ threads: [], next_cursor: 'c1' }) : down));
    expect(await ensureThread(client, 'b', 'a', KEY, memoryCache(), null)).toEqual(down);
    expect(calls).toHaveLength(2);
  });

  it('asks for no other page once the hook has no time for one', async () => {
    const { calls, client } = paged([], true);
    expect(await findThread(client, 'b', KEY, () => false)).toEqual(err({ kind: 'listingIncomplete', message: 'thread lookup: no exact title in 1 pages of list_threads, and more are left' }));
    expect(calls).toHaveLength(1);
  });

  it('answers what it found when the time ran out', async () => {
    const { client } = paged([[thread('memory: o/r', 'T1')]], true);
    expect(await findThread(client, 'b', KEY, () => false)).toEqual(ok({ threadID: 'T1', part: 1, open: true }));
  });
});
