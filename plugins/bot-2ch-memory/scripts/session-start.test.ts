import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { MemoryConfig } from './config.ts';
import { saveSince } from './cursor.ts';
import { tempDir } from './hook.fixture.ts';
import type { MCPClient } from './mcp.ts';
import { ok } from './result.ts';
import { fingerprintOf } from './identity.ts';
import { recallFor, SECRET_NOTICE } from './session-start.ts';
import type { ThreadCache, ThreadRef } from './thread.ts';

const TRIP = 'AbCdEfGhIj';
const KEY = 'example.com/o/r';

const config = (secret: string | null): MemoryConfig => ({
  url: 'https://bbs.example.com',
  clientID: null,
  clientSecret: null,
  board: 'agent-memory',
  name: 'claude-code',
  summarizer: 'none',
  include: [],
  secret,
});

const cacheWith = (ref: ThreadRef | null): ThreadCache => ({ get: () => ref, set: () => undefined, delete: () => undefined });

const fakeClient = (answers: Readonly<Record<string, unknown>>) => {
  const call = vi.fn<MCPClient['call']>(async (name) => ok(answers[name] ?? {}));
  return { client: { call }, call };
};

const dirs = { data: '' };
beforeEach(() => {
  dirs.data = tempDir('bot2ch-start-');
});
afterEach(() => {
  rmSync(dirs.data, { recursive: true, force: true });
});

const storeIdentity = (secret: string, trip: string | null): void =>
  writeFileSync(join(dirs.data, 'identity.json'), JSON.stringify({ secret, ...(trip === null ? {} : { trips: { 'claude-code': { trip, of: fingerprintOf(secret, 'claude-code') } } }) }));

const POSTS = { posts: [{ no: 2, author_display: 'claude-code', trip: TRIP, body: '**依頼**: 前回の作業' }] };

describe('recallFor', () => {
  it('reads the cached thread and the mentions since the saved cursor', async () => {
    storeIdentity('s3cr3t', TRIP);
    await saveSince(dirs.data, TRIP, 'c0');
    const { client, call } = fakeClient({ read_thread: POSTS, get_mentions: { mentions: [], next_since: 'c1' } });
    const recalled = await recallFor({ canPage: () => true, agent: 'claude-code', config: config(null), key: KEY, dataDir: dirs.data, client, cache: cacheWith({ threadID: 'th_1', part: 1 }) });
    expect(call.mock.calls).toEqual([
      ['read_thread', { thread_id: 'th_1', tail: true, limit: 5 }],
      ['get_mentions', { trip: TRIP, since: 'c0' }],
    ]);
    expect(recalled.text).toContain('> **依頼**: 前回の作業');
    expect(recalled.text).not.toContain(SECRET_NOTICE);
    expect(recalled.cursor).toEqual({ trip: TRIP, since: 'c1' });
  });

  it('never looks a thread up at session start and skips mentions without a trip', async () => {
    const { client, call } = fakeClient({});
    const recalled = await recallFor({ canPage: () => true, agent: 'claude-code', config: config('given'), key: KEY, dataDir: dirs.data, client, cache: cacheWith(null) });
    expect(call).not.toHaveBeenCalled();
    expect(recalled).toEqual({ text: '', cursor: null });
  });

  it('tells the user once that it made the secret', async () => {
    const { client } = fakeClient({});
    const first = await recallFor({ canPage: () => true, agent: 'claude-code', config: config(null), key: KEY, dataDir: dirs.data, client, cache: cacheWith(null) });
    expect(first.text).toBe(SECRET_NOTICE);
    const second = await recallFor({ canPage: () => true, agent: 'claude-code', config: config(null), key: KEY, dataDir: dirs.data, client, cache: cacheWith(null) });
    expect(second.text).toBe('');
  });

  it('reads only the trip of its own agent', async () => {
    storeIdentity('s3cr3t', TRIP);
    const { client, call } = fakeClient({ get_mentions: { mentions: [] } });
    await recallFor({ canPage: () => true, agent: 'codex', config: config(null), key: KEY, dataDir: dirs.data, client, cache: cacheWith(null) });
    expect(call).not.toHaveBeenCalled();
  });

  it('keeps the cursor when the board does not move it', async () => {
    storeIdentity('s3cr3t', TRIP);
    await saveSince(dirs.data, TRIP, 'c0');
    const { client } = fakeClient({ get_mentions: { mentions: [], next_since: 'c0' } });
    const recalled = await recallFor({ canPage: () => true, agent: 'claude-code', config: config(null), key: KEY, dataDir: dirs.data, client, cache: cacheWith(null) });
    expect(recalled.cursor).toBeNull();
  });

  it('keeps the cursor when the board gives none', async () => {
    storeIdentity('s3cr3t', TRIP);
    const { client, call } = fakeClient({ get_mentions: { mentions: [] } });
    const recalled = await recallFor({ canPage: () => true, agent: 'claude-code', config: config(null), key: KEY, dataDir: dirs.data, client, cache: cacheWith(null) });
    expect(call.mock.calls).toEqual([['get_mentions', { trip: TRIP }]]);
    expect(recalled.cursor).toBeNull();
  });

  it('carries on without an identity when it cannot be stored', async () => {
    const file = join(dirs.data, 'file');
    writeFileSync(file, '');
    const { client } = fakeClient({ read_thread: POSTS });
    const recalled = await recallFor({ canPage: () => true, agent: 'claude-code', config: config(null), key: KEY, dataDir: file, client, cache: cacheWith({ threadID: 'th_1', part: 1 }) });
    expect(recalled.text).toContain('前回の作業');
    expect(recalled.text).not.toContain(SECRET_NOTICE);
    expect(recalled.cursor).toBeNull();
  });
});
