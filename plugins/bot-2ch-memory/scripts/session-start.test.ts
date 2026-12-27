import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { nodeFS } from './platform-node.ts';
import type { MemoryConfig } from './config.ts';
import { saveSince } from './cursor.ts';
import { tempDir } from './hook.fixture.ts';
import type { MCPClient, ToolError } from './mcp.ts';
import { authFileOf, savePortalAuth } from './oauth-store.ts';
import { legacyTokenNotice, loginNotice } from './recall.ts';
import { err, ok, type Result } from './result.ts';
import { fingerprintOf } from './identity.ts';
import { recallFor, SECRET_NOTICE, SHORT_SECRET_NOTICE } from './session-start.ts';
import type { ThreadCache, ThreadRef } from './thread.ts';
import type { Checkout, View } from './checkout.ts';

const TRIP = 'AbCdEfGhIj';
const LOGIN = '/plugin/scripts/login.ts';
const PORTAL = 'https://portal.example.com/mcp';
const KEY = 'example.com/o/r';

const config = (secret: string | null, portalURL: string | null = null, legacyServiceToken = false): MemoryConfig => ({
  url: 'https://bbs.example.com',
  portalURL,
  toolPrefix: 'bot2ch_',
  board: 'agent-memory',
  name: 'claude-code',
  summarizer: 'none',
  include: [],
  secret,
  legacyServiceToken,
});

const seeAll = async (): Promise<View> => ({ kind: 'all' });

const cacheWith = (ref: ThreadRef | null): ThreadCache => ({ get: async () => ref, set: async () => undefined, delete: async () => undefined });

const fakeClient = (answers: Readonly<Record<string, unknown>>) => {
  const call = vi.fn<MCPClient['call']>(async (name) => ok(answers[name] ?? {}));
  return { client: { call }, call };
};

const dirs = { data: '', home: '' };
beforeEach(() => {
  dirs.data = tempDir('bot2ch-start-');
  dirs.home = tempDir('bot2ch-start-home-');
});
afterEach(() => {
  rmSync(dirs.data, { recursive: true, force: true });
  rmSync(dirs.home, { recursive: true, force: true });
});

const storeIdentity = (secret: string, trip: string | null): void =>
  writeFileSync(join(dirs.data, 'identity.json'), JSON.stringify({ secret, ...(trip === null ? {} : { trips: { 'claude-code': { trip, of: fingerprintOf(secret, 'claude-code') } } }) }));

const POSTS = { posts: [{ no: 2, author_display: 'claude-code', trip: TRIP, body: '**依頼**: 前回の作業' }] };

describe('recallFor', () => {
  it('reads the cached thread and the mentions since the saved cursor', async () => {
    storeIdentity('s3cr3t', TRIP);
    await saveSince(nodeFS, dirs.data, TRIP, 'c0');
    const { client, call } = fakeClient({ read_thread: POSTS, get_mentions: { mentions: [], next_since: 'c1' } });
    const recalled = await recallFor({
      fs: nodeFS,
      home: dirs.home,
      loginScript: LOGIN,
      viewOf: seeAll,
      canPage: () => true,
      agent: 'claude-code',
      config: config(null),
      key: KEY,
      dataDir: dirs.data,
      client,
      cache: cacheWith({ threadID: 'th_1', part: 1 }),
    });
    expect(call.mock.calls).toEqual([
      ['read_thread', { thread_id: 'th_1', tail: true, limit: 30, max_chars: 20_000 }],
      ['get_mentions', { trip: TRIP, since: 'c0' }],
    ]);
    expect(recalled.text).toContain('> **依頼**: 前回の作業');
    expect(recalled.text).not.toContain(SECRET_NOTICE);
    expect(recalled.cursor).toEqual({ trip: TRIP, since: 'c1' });
  });

  it('looks the thread up when none is cached, making none, and skips mentions without a trip', async () => {
    const { client, call } = fakeClient({ list_threads: { threads: [] } });
    const recalled = await recallFor({
      fs: nodeFS,
      home: dirs.home,
      loginScript: LOGIN,
      viewOf: seeAll,
      canPage: () => true,
      agent: 'claude-code',
      config: config('given-secret'),
      key: KEY,
      dataDir: dirs.data,
      client,
      cache: cacheWith(null),
    });
    expect(call.mock.calls.map(([name]) => name)).toEqual(['list_threads']);
    expect(recalled).toEqual({ text: '', cursor: null });
  });

  it.each([
    [false, 1],
    [true, 6],
  ])('looks through more pages only while the hook has time for them: %s', async (hasTime, pages) => {
    const { client, call } = fakeClient({ list_threads: { threads: [], next_cursor: 'more' } });
    const recalled = await recallFor({
      fs: nodeFS,
      home: dirs.home,
      loginScript: LOGIN,
      viewOf: seeAll,
      canPage: () => hasTime,
      agent: 'claude-code',
      config: config('given-secret'),
      key: KEY,
      dataDir: dirs.data,
      client,
      cache: cacheWith(null),
    });
    expect(call.mock.calls.map(([name]) => name)).toEqual(Array.from({ length: pages }, () => 'list_threads'));
    expect(recalled).toEqual({ text: '', cursor: null });
  });

  // A new machine (no threads.json) recalls from its first session, as the flush would find the thread.
  it.each<[string, string, readonly [string, ThreadRef][]]>([
    ['caches an open thread it looked up', 'open', [[KEY, { threadID: 'th_9', part: 2 }]]],
    ['reads a full one without caching it: the flush moves on to the next part', 'full', []],
  ])('%s and reads it', async (_name, state, expectedSets) => {
    storeIdentity('s3cr3t', TRIP);
    const sets: [string, ThreadRef][] = [];
    // set lands a tick late, as a file write does: the recall must wait for it before it answers.
    const cache: ThreadCache = {
      get: async () => null,
      set: async (key, ref) => {
        await new Promise((resolve) => setTimeout(resolve, 1));
        sets.push([key, ref]);
      },
      delete: async () => undefined,
    };
    const { client, call } = fakeClient({ list_threads: { threads: [{ id: 'th_9', title: `memory: ${KEY} Part2`, state }] }, read_thread: POSTS, get_mentions: { mentions: [] } });
    const recalled = await recallFor({
      fs: nodeFS,
      home: dirs.home,
      loginScript: LOGIN,
      viewOf: seeAll,
      canPage: () => true,
      agent: 'claude-code',
      config: config(null),
      key: KEY,
      dataDir: dirs.data,
      client,
      cache,
    });
    expect(call.mock.calls.slice(0, 2)).toEqual([
      ['list_threads', { board: 'agent-memory', query: `memory: ${KEY}`, sort: 'new', direction: 'desc', limit: 50 }],
      ['read_thread', { thread_id: 'th_9', tail: true, limit: 30, max_chars: 20_000 }],
    ]);
    expect([recalled.text.includes('前回の作業'), sets]).toEqual([true, expectedSets]);
  });

  it('tells the user once that it made the secret', async () => {
    const { client } = fakeClient({});
    const first = await recallFor({
      fs: nodeFS,
      home: dirs.home,
      loginScript: LOGIN,
      viewOf: seeAll,
      canPage: () => true,
      agent: 'claude-code',
      config: config(null),
      key: KEY,
      dataDir: dirs.data,
      client,
      cache: cacheWith(null),
    });
    expect(first.text).toBe(SECRET_NOTICE);
    const second = await recallFor({
      fs: nodeFS,
      home: dirs.home,
      loginScript: LOGIN,
      viewOf: seeAll,
      canPage: () => true,
      agent: 'claude-code',
      config: config(null),
      key: KEY,
      dataDir: dirs.data,
      client,
      cache: cacheWith(null),
    });
    expect(second.text).toBe('');
  });

  it('reads only the trip of its own agent', async () => {
    storeIdentity('s3cr3t', TRIP);
    const { client, call } = fakeClient({ get_mentions: { mentions: [] } });
    await recallFor({
      fs: nodeFS,
      home: dirs.home,
      loginScript: LOGIN,
      viewOf: seeAll,
      canPage: () => true,
      agent: 'codex',
      config: config(null),
      key: KEY,
      dataDir: dirs.data,
      client,
      cache: cacheWith(null),
    });
    expect(call.mock.calls.map(([name]) => name)).toEqual(['list_threads']);
  });

  it('keeps the cursor when the board does not move it', async () => {
    storeIdentity('s3cr3t', TRIP);
    await saveSince(nodeFS, dirs.data, TRIP, 'c0');
    const { client } = fakeClient({ get_mentions: { mentions: [], next_since: 'c0' } });
    const recalled = await recallFor({
      fs: nodeFS,
      home: dirs.home,
      loginScript: LOGIN,
      viewOf: seeAll,
      canPage: () => true,
      agent: 'claude-code',
      config: config(null),
      key: KEY,
      dataDir: dirs.data,
      client,
      cache: cacheWith(null),
    });
    expect(recalled.cursor).toBeNull();
  });

  it('keeps the cursor when the board gives none', async () => {
    storeIdentity('s3cr3t', TRIP);
    const { client, call } = fakeClient({ get_mentions: { mentions: [] } });
    const recalled = await recallFor({
      fs: nodeFS,
      home: dirs.home,
      loginScript: LOGIN,
      viewOf: seeAll,
      canPage: () => true,
      agent: 'claude-code',
      config: config(null),
      key: KEY,
      dataDir: dirs.data,
      client,
      cache: cacheWith(null),
    });
    expect(call.mock.calls.slice(1)).toEqual([['get_mentions', { trip: TRIP }]]);
    expect(recalled.cursor).toBeNull();
  });

  it('carries on without an identity when it cannot be stored', async () => {
    const file = join(dirs.data, 'file');
    writeFileSync(file, '');
    const { client } = fakeClient({ read_thread: POSTS });
    const recalled = await recallFor({
      fs: nodeFS,
      home: dirs.home,
      loginScript: LOGIN,
      viewOf: seeAll,
      canPage: () => true,
      agent: 'claude-code',
      config: config(null),
      key: KEY,
      dataDir: file,
      client,
      cache: cacheWith({ threadID: 'th_1', part: 1 }),
    });
    expect(recalled.text).toContain('前回の作業');
    expect(recalled.text).not.toContain(SECRET_NOTICE);
    expect(recalled.cursor).toBeNull();
  });
});

const savedAuth = (resource: string) => ({
  resource,
  issuer: 'https://portal.example.com',
  tokenEndpoint: 'https://portal.example.com/token',
  revocationEndpoint: null,
  clientID: 'client-1',
  accessToken: 'at-1',
  refreshToken: null,
  expiresAtMS: null,
});

describe('recallFor: Portal login', () => {
  const recall = (client: MCPClient, portalURL: string | null, ref: ThreadRef | null = { threadID: 'th_1', part: 1 }) =>
    recallFor({
      fs: nodeFS,
      home: dirs.home,
      loginScript: LOGIN,
      viewOf: seeAll,
      canPage: () => true,
      agent: 'claude-code',
      config: config('given-secret', portalURL),
      key: KEY,
      dataDir: dirs.data,
      client,
      cache: cacheWith(ref),
    });

  it('tells the user to log in without a call when the Portal is set and portal.json is missing', async () => {
    const { client, call } = fakeClient({ read_thread: POSTS });
    const recalled = await recall(client, PORTAL);
    expect(call).not.toHaveBeenCalled();
    expect(recalled).toEqual({ text: loginNotice('notLoggedIn', LOGIN, PORTAL), cursor: null });
    expect(recalled.text).toContain(`--portal-url '${PORTAL}'`);
  });

  it('adds the secret notice to the login notice when it just made the secret, still without a call', async () => {
    const { client, call } = fakeClient({ read_thread: POSTS });
    const recalled = await recallFor({
      fs: nodeFS,
      home: dirs.home,
      loginScript: LOGIN,
      viewOf: seeAll,
      canPage: () => true,
      agent: 'claude-code',
      config: config(null, PORTAL),
      key: KEY,
      dataDir: dirs.data,
      client,
      cache: cacheWith(null),
    });
    expect(call).not.toHaveBeenCalled();
    expect(recalled).toEqual({ text: `${loginNotice('notLoggedIn', LOGIN, PORTAL)}\n${SECRET_NOTICE}`, cursor: null });
  });

  it('gives only the login notice when the secret was made before', async () => {
    storeIdentity('s3cr3t', TRIP);
    const { client, call } = fakeClient({ read_thread: POSTS });
    const recalled = await recallFor({
      fs: nodeFS,
      home: dirs.home,
      loginScript: LOGIN,
      viewOf: seeAll,
      canPage: () => true,
      agent: 'claude-code',
      config: config(null, PORTAL),
      key: KEY,
      dataDir: dirs.data,
      client,
      cache: cacheWith(null),
    });
    expect(call).not.toHaveBeenCalled();
    expect(recalled).toEqual({ text: loginNotice('notLoggedIn', LOGIN, PORTAL), cursor: null });
  });

  it('tells the user to log in when portal.json was saved for another Portal', async () => {
    await savePortalAuth(nodeFS, authFileOf(dirs.home), savedAuth('https://other.example.com/mcp'));
    const { client, call } = fakeClient({ read_thread: POSTS });
    expect((await recall(client, PORTAL)).text).toBe(loginNotice('notLoggedIn', LOGIN, PORTAL));
    expect(call).not.toHaveBeenCalled();
  });

  it('calls the board when portal.json is for this Portal, or when there is no Portal', async () => {
    await savePortalAuth(nodeFS, authFileOf(dirs.home), savedAuth(PORTAL));
    const viaPortal = fakeClient({ read_thread: POSTS });
    expect((await recall(viaPortal.client, PORTAL)).text).toContain('前回の作業');
    rmSync(authFileOf(dirs.home));
    const direct = fakeClient({ read_thread: POSTS });
    expect((await recall(direct.client, null)).text).toContain('前回の作業');
  });

  it('names this Portal in the notice when the Portal turns the saved login down', async () => {
    await savePortalAuth(nodeFS, authFileOf(dirs.home), savedAuth(PORTAL));
    const call = vi.fn<MCPClient['call']>(async () => err({ kind: 'unauthorized', reason: 'notLoggedIn' }));
    const recalled = await recall({ call }, PORTAL);
    expect(call).toHaveBeenCalledTimes(1);
    expect(recalled).toEqual({ text: loginNotice('notLoggedIn', LOGIN, PORTAL), cursor: null });
  });

  it('says the Portal denied the call and saves no cursor when the Portal answers 403', async () => {
    storeIdentity('s3cr3t', TRIP);
    await saveSince(nodeFS, dirs.data, TRIP, 'c0');
    await savePortalAuth(nodeFS, authFileOf(dirs.home), savedAuth(PORTAL));
    const call = vi.fn<MCPClient['call']>(async () => err({ kind: 'unauthorized', reason: 'portalDenied' }));
    const recalled = await recall({ call }, PORTAL);
    expect(call).toHaveBeenCalledTimes(1);
    expect(recalled).toEqual({ text: loginNotice('portalDenied', LOGIN, PORTAL), cursor: null });
  });

  // A new machine with no thread cached and no trip calls only list_threads: its refusal must still be told.
  it('tells the login notice when the thread lookup is unauthorized and nothing else is called', async () => {
    const call = vi.fn<MCPClient['call']>(async () => err({ kind: 'unauthorized', reason: 'accessBlocked' }));
    const recalled = await recallFor({
      fs: nodeFS,
      home: dirs.home,
      loginScript: LOGIN,
      viewOf: seeAll,
      canPage: () => true,
      agent: 'claude-code',
      config: config('given-secret'),
      key: KEY,
      dataDir: dirs.data,
      client: { call },
      cache: cacheWith(null),
    });
    expect([call.mock.calls.map(([name]) => name), recalled]).toEqual([['list_threads'], { text: loginNotice('accessBlocked', LOGIN, null), cursor: null }]);
  });

  it('adds the notice and saves no cursor when a call is unauthorized', async () => {
    storeIdentity('s3cr3t', TRIP);
    await saveSince(nodeFS, dirs.data, TRIP, 'c0');
    const call = vi.fn<MCPClient['call']>(async (name, args): Promise<Result<unknown, ToolError>> => {
      if (name === 'read_thread') return ok(POSTS);
      return 'cursor' in args ? err({ kind: 'unauthorized', reason: 'accessBlocked' }) : ok({ mentions: [], next_cursor: 'mc1_a', next_since: 'c1' });
    });
    const recalled = await recallFor({
      fs: nodeFS,
      home: dirs.home,
      loginScript: LOGIN,
      viewOf: seeAll,
      canPage: () => true,
      agent: 'claude-code',
      config: config(null),
      key: KEY,
      dataDir: dirs.data,
      client: { call },
      cache: cacheWith({ threadID: 'th_1', part: 1 }),
    });
    expect(recalled.text).toContain(loginNotice('accessBlocked', LOGIN, null));
    expect(recalled.text).toContain('前回の作業');
    expect(recalled.cursor).toBeNull();
  });
});

describe('recallFor: a 0.3.0 service token left in the settings', () => {
  const recall = (client: MCPClient, secret: string | null, portalURL: string | null, ref: ThreadRef | null = null) =>
    recallFor({
      fs: nodeFS,
      home: dirs.home,
      loginScript: LOGIN,
      viewOf: seeAll,
      canPage: () => true,
      agent: 'claude-code',
      config: config(secret, portalURL, true),
      key: KEY,
      dataDir: dirs.data,
      client,
      cache: cacheWith(ref),
    });

  it('says the service token is no longer read, even when the board has nothing to read', async () => {
    const { client, call } = fakeClient({});
    expect(await recall(client, 'given-secret', null)).toEqual({ text: legacyTokenNotice(LOGIN), cursor: null });
    expect(call.mock.calls.map(([name]) => name)).toEqual(['list_threads']);
  });

  it('puts it first, before the Access notice and the secret notice', async () => {
    const call = vi.fn<MCPClient['call']>(async () => err({ kind: 'unauthorized', reason: 'accessBlocked' }));
    const recalled = await recall({ call }, null, null, { threadID: 'th_1', part: 1 });
    expect(recalled.text).toBe([legacyTokenNotice(LOGIN), loginNotice('accessBlocked', LOGIN, null), SECRET_NOTICE].join('\n'));
  });

  it('stays quiet once portal_url is set', async () => {
    await savePortalAuth(nodeFS, authFileOf(dirs.home), savedAuth(PORTAL));
    const { client } = fakeClient({ read_thread: POSTS });
    const recalled = await recall(client, 'given-secret', PORTAL, { threadID: 'th_1', part: 1 });
    expect(recalled.text).toContain('前回の作業');
    expect(recalled.text).not.toContain(legacyTokenNotice(LOGIN));
  });

  it('says nothing about it without an old key', async () => {
    const { client } = fakeClient({});
    const recalled = await recallFor({
      fs: nodeFS,
      home: dirs.home,
      loginScript: LOGIN,
      viewOf: seeAll,
      canPage: () => true,
      agent: 'claude-code',
      config: config('given-secret'),
      key: KEY,
      dataDir: dirs.data,
      client,
      cache: cacheWith(null),
    });
    expect(recalled.text).toBe('');
  });
});

describe('recallFor: the current checkout', () => {
  const footer = (checkout: string): string => `\n\n<sub>session 1 · claude-code · opus · ${checkout}</sub>`;
  const row = (no: number, body: string, trip: string | null = null) => ({ no, author_display: 'claude-code', trip, body });
  const recall = (client: MCPClient, viewOf: (checkouts: readonly Checkout[]) => Promise<View>) =>
    recallFor({
      fs: nodeFS,
      home: dirs.home,
      loginScript: LOGIN,
      viewOf,
      canPage: () => true,
      agent: 'claude-code',
      config: config(null),
      key: KEY,
      dataDir: dirs.data,
      client,
      cache: cacheWith({ threadID: 'th_1', part: 1 }),
    });
  const onMain: View = { kind: 'scoped', current: 'main', live: new Set(['main', 'feat/open']), isAncestor: () => false };

  it('asks the view about the checkouts of the posts it read', async () => {
    const { client } = fakeClient({ read_thread: { posts: [row(1, `a${footer('main@aaaaaaa')}`), row(2, 'no footer'), row(3, `c${footer('@ccccccc')}`)] } });
    const viewOf = vi.fn<(checkouts: readonly Checkout[]) => Promise<View>>(seeAll);
    await recall(client, viewOf);
    expect(viewOf.mock.calls).toEqual([
      [
        [
          { branch: 'main', sha: 'aaaaaaa' },
          { branch: null, sha: 'ccccccc' },
        ],
      ],
    ]);
  });

  it('leaves out the posts of another branch HEAD has not merged, and shows the newest 5 of the rest', async () => {
    const posts = [...Array.from({ length: 6 }, (_, i) => row(i + 1, `main ${i + 1}${footer('main@aaaaaaa')}`)), row(7, `open 7${footer('feat/open@bbbbbbb')}`), row(8, `old 8`)];
    const { client } = fakeClient({ read_thread: { posts } });
    const { text } = await recall(client, async () => onMain);
    expect(text.match(/>>\d+/g)).toEqual(['>>3', '>>4', '>>5', '>>6', '>>8']);
  });

  it('shows everything the view lets through', async () => {
    const { client } = fakeClient({ read_thread: { posts: [row(1, `open${footer('feat/open@bbbbbbb')}`)] } });
    expect((await recall(client, seeAll)).text).toContain('>>1');
  });

  it('gives the 1500 characters to the newest own post that is shown', async () => {
    storeIdentity('s3cr3t', TRIP);
    const long = 'x'.repeat(1000);
    const posts = [row(1, `${long}${footer('main@aaaaaaa')}`, TRIP), row(2, `${long}${footer('feat/open@bbbbbbb')}`, TRIP)];
    const { client } = fakeClient({ read_thread: { posts }, get_mentions: { mentions: [] } });
    const { text } = await recall(client, async () => onMain);
    expect(text).toContain(long);
    expect(text).not.toContain('>>2');
  });
});

describe('recallFor, a configured secret the board may refuse', () => {
  const recalledWith = async (secret: string | null, portalURL: string | null = null): Promise<string> => {
    const { client } = fakeClient({ list_threads: { threads: [] } });
    const deps = { fs: nodeFS, home: dirs.home, loginScript: LOGIN, viewOf: seeAll, canPage: () => true, agent: 'codex' as const, key: KEY, dataDir: dirs.data, client, cache: cacheWith(null) };
    return (await recallFor({ ...deps, config: config(secret, portalURL) })).text;
  };

  it('says it is too short and what a new one changes, without the secret or its length', () => {
    expect(SHORT_SECRET_NOTICE).toBe(
      'bot-2ch-memory: 設定した secret が短すぎます。板が投稿を断ることがあり、断られたターンは手元に溜まります。12 文字以上のランダムな secret に変えてください（変えると◆も新しくなります）',
    );
  });

  // Counted as the board counts: characters after NFC, so a letter with a combining mark is one.
  it.each(['x', 'eleven-char', 'e\u0301'.repeat(11), '🔑'.repeat(11)])('says so for %j', async (secret) => {
    expect(await recalledWith(secret)).toBe(SHORT_SECRET_NOTICE);
  });

  it.each(['twelve-chars', '🔑'.repeat(12)])('says nothing for %j', async (secret) => {
    expect(await recalledWith(secret)).toBe('');
  });

  it('says nothing of it for a secret the plugin made', async () => {
    expect(await recalledWith(null)).toBe(SECRET_NOTICE);
  });

  it('says so beside the login notice too', async () => {
    expect(await recalledWith('x', PORTAL)).toBe([loginNotice('notLoggedIn', LOGIN, PORTAL), SHORT_SECRET_NOTICE].join('\n'));
  });
});
