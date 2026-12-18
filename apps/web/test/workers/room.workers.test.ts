import type { Thread, ThreadID } from '@bot-2ch/domain/model';
import { runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { RoomDO } from '../../src/realtime/room';
import { MAX_CLIENT_CONNECTIONS, ROOM_TAG_HEADER, withRoomTag } from '../../src/server/services/realtime/admission';
import type { BoardBatch } from '../../src/server/services/realtime/board-batch';

// The Room DO in workerd (design spec §2.3). Hibernation cannot be forced from a test; the DO keeps no fields, so
// "rebuilt after hibernation" is shown by seeding ctx.storage / the alarm and then sending the event.

const THREAD_ID = '01JFZ8Y3X5K7M9N0P1Q2R3S4TA' as ThreadID;
const OTHER_ID = '01JFZ8Y3X5K7M9N0P1Q2R3S4TB' as ThreadID;
const thread = (id: ThreadID, postCount: number): Thread => ({
  id,
  board: 'news' as Thread['board'],
  title: 'スレ',
  createdAt: 1,
  lastPostedAt: postCount,
  postCount,
  state: { kind: 'open' },
});

let rooms = 0;
/** A fresh room per test: DO storage persists across tests in the same file. */
const room = (kind: 'thread' | 'board') => {
  rooms += 1;
  return env.ROOM.getByName(`${kind}:${rooms}`);
};

type Client = { readonly ws: WebSocket; readonly frames: () => readonly string[] };

const settle = async (ms = 50) => new Promise((resolve) => setTimeout(resolve, ms));

const upgradeAs = (tag?: string): HeadersInit => (tag === undefined ? { upgrade: 'websocket' } : { upgrade: 'websocket', [ROOM_TAG_HEADER]: tag });

const open = async (stub: DurableObjectStub<RoomDO>, headers: HeadersInit = upgradeAs('ws:alice@example.com')): Promise<Client> => {
  const res = await stub.fetch('https://room.internal/', { headers });
  expect(res.status).toBe(101);
  const ws = res.webSocket;
  if (ws === null) throw new Error('no websocket');
  let frames: readonly string[] = [];
  ws.addEventListener('message', (event) => {
    frames = [...frames, String(event.data)];
  });
  ws.accept();
  return { ws, frames: () => frames };
};

const storedLastNo = async (stub: DurableObjectStub<RoomDO>) => runInDurableObject(stub, async (_instance: RoomDO, state) => state.storage.get<number>('lastNo'));

describe('RoomDO: the thread room', () => {
  it('greets a socket with the stored lastNo (rebuilt from storage)', async () => {
    const stub = room('thread');
    await runInDurableObject(stub, async (_instance: RoomDO, state) => state.storage.put('lastNo', 7));

    const client = await open(stub);
    await settle();

    expect(client.frames()).toEqual(['{"type":"posted","lastNo":7}']);
  });

  it('sends no hello before any post', async () => {
    const client = await open(room('thread'));
    client.ws.send('ping');
    await settle();

    expect(client.frames()).toEqual(['pong']);
  });

  it('broadcasts a newer lastNo to every socket and stores it', async () => {
    const stub = room('thread');
    const first = await open(stub);
    const second = await open(stub, upgradeAs('ws:bob@example.com'));

    await stub.notify({ kind: 'posted', lastNo: 3 });
    await settle();

    expect(first.frames()).toEqual(['{"type":"posted","lastNo":3}']);
    expect(second.frames()).toEqual(['{"type":"posted","lastNo":3}']);
    expect(await storedLastNo(stub)).toBe(3);
  });

  it('is idempotent: a duplicate or older notify sends nothing and keeps the max (retryable)', async () => {
    const stub = room('thread');
    const client = await open(stub);

    await stub.notify({ kind: 'posted', lastNo: 5 });
    await stub.notify({ kind: 'posted', lastNo: 5 });
    await stub.notify({ kind: 'posted', lastNo: 4 });
    await settle();

    expect(client.frames()).toEqual(['{"type":"posted","lastNo":5}']);
    expect(await storedLastNo(stub)).toBe(5);
  });

  it('relays a deletion to every socket and stores nothing (a retried one is relayed again)', async () => {
    const stub = room('thread');
    await stub.notify({ kind: 'posted', lastNo: 5 });
    const first = await open(stub);
    const second = await open(stub, upgradeAs('ws:bob@example.com'));

    await stub.notify({ kind: 'deleted', no: 2 });
    await stub.notify({ kind: 'deleted', no: 2 });
    await settle();

    expect(first.frames()).toEqual(['{"type":"posted","lastNo":5}', '{"type":"deleted","no":2}', '{"type":"deleted","no":2}']);
    expect(second.frames()).toEqual(['{"type":"posted","lastNo":5}', '{"type":"deleted","no":2}', '{"type":"deleted","no":2}']);
    expect(await storedLastNo(stub)).toBe(5);
  });

  it('closes a socket that sends anything but ping with 1008, relaying nothing', async () => {
    const stub = room('thread');
    const sender = await open(stub);
    const other = await open(stub, upgradeAs('ws:bob@example.com'));
    let closedWith: readonly [number, string] | undefined;
    sender.ws.addEventListener('close', (event) => {
      closedWith = [event.code, event.reason];
    });

    sender.ws.send('ping');
    sender.ws.send('{"type":"posted","lastNo":99}');
    await settle();

    expect(sender.frames()).toEqual(['pong']);
    expect(closedWith).toEqual([1008, 'unexpected frame']);
    expect(other.frames()).toEqual([]);
    expect(await storedLastNo(stub)).toBeUndefined();
    expect(await runInDurableObject(stub, async (_instance: RoomDO, state) => state.getWebSockets().length)).toBe(1);
  });

  it('keeps a socket whose pings reach the handler (no auto-response)', async () => {
    const stub = room('thread');
    const client = await open(stub);
    await runInDurableObject(stub, async (instance: RoomDO, state) => {
      const [server] = state.getWebSockets();
      if (server !== undefined) await instance.webSocketMessage(server, 'ping');
    });
    await settle();

    expect(client.frames()).toEqual([]);
    expect(await runInDurableObject(stub, async (_instance: RoomDO, state) => state.getWebSockets().length)).toBe(1);
  });

  it('forgets a socket the client closed', async () => {
    const stub = room('thread');
    const client = await open(stub);
    await open(stub, upgradeAs('ws:bob@example.com'));

    client.ws.close(1000, 'bye');
    await settle();

    expect(await runInDurableObject(stub, async (_instance: RoomDO, state) => state.getWebSockets().length)).toBe(1);
  });
});

describe('RoomDO: admission', () => {
  it('refuses a request that is not a WebSocket upgrade', async () => {
    const res = await room('thread').fetch('https://room.internal/');

    expect(res.status).toBe(426);
  });

  it(`caps one principal at ${MAX_CLIENT_CONNECTIONS} sockets per room with 429 and Retry-After`, async () => {
    const stub = room('thread');
    for (let i = 0; i < MAX_CLIENT_CONNECTIONS; i += 1) await open(stub, upgradeAs('ws:alice@example.com'));

    const refused = await stub.fetch('https://room.internal/', { headers: upgradeAs('ws:alice@example.com') });
    const otherPrincipal = await stub.fetch('https://room.internal/', { headers: upgradeAs('ws:bob@example.com') });

    expect(refused.status).toBe(429);
    expect(refused.headers.get('retry-after')).toBe('30');
    expect(otherPrincipal.status).toBe(101);
  });

  it('counts requests without a room tag together in one shared bucket (never uncapped)', async () => {
    const stub = room('thread');
    for (let i = 0; i < MAX_CLIENT_CONNECTIONS; i += 1) await open(stub, upgradeAs());

    const refused = await stub.fetch('https://room.internal/', { headers: upgradeAs() });

    expect(refused.status).toBe(429);
    expect(await runInDurableObject(stub, async (_instance: RoomDO, state) => state.getWebSockets('ws:unverified').length)).toBe(MAX_CLIENT_CONNECTIONS);
  });

  it('counts a principal whose key is over the 256-character tag limit by its hashed tag', async () => {
    const stub = room('thread');
    const tagged = await withRoomTag(new Request('https://room.internal/', { headers: upgradeAs() }), `ws:${'a'.repeat(300)}@example.com`);
    const tag = tagged.headers.get(ROOM_TAG_HEADER) ?? '';

    await open(stub, upgradeAs(tag));

    expect(tag).toMatch(/^ws:sha256:[0-9a-f]{64}$/);
    expect(await runInDurableObject(stub, async (_instance: RoomDO, state) => state.getWebSockets(tag).length)).toBe(1);
  });

  it('counts a raw tag header over the limit in the shared bucket, since the service never sends one', async () => {
    const stub = room('thread');

    await open(stub, upgradeAs(`ws:${'a'.repeat(300)}`));

    expect(await runInDurableObject(stub, async (_instance: RoomDO, state) => state.getWebSockets('ws:unverified').length)).toBe(1);
  });
});

describe('RoomDO: the board room', () => {
  it('queues changes and sets one alarm instead of sending at once', async () => {
    const stub = room('board');
    const client = await open(stub);

    await stub.notify({ kind: 'board', change: { kind: 'upsert', thread: thread(THREAD_ID, 2) } });
    await stub.notify({ kind: 'board', change: { kind: 'upsert', thread: thread(THREAD_ID, 3) } });
    await stub.notify({ kind: 'board', change: { kind: 'deleted', threadID: OTHER_ID } });
    await settle();

    const stored = await runInDurableObject(stub, async (_instance: RoomDO, state) => ({ pending: await state.storage.get<BoardBatch>('pending'), alarm: await state.storage.getAlarm() }));
    expect(client.frames()).toEqual([]);
    expect(stored.pending).toEqual([
      { kind: 'upsert', thread: thread(THREAD_ID, 3) },
      { kind: 'deleted', threadID: OTHER_ID },
    ]);
    expect(stored.alarm).not.toBeNull();
  });

  it('sends the merged batch on the alarm and clears it', async () => {
    const stub = room('board');
    const client = await open(stub);
    await stub.notify({ kind: 'board', change: { kind: 'upsert', thread: thread(THREAD_ID, 2) } });
    await stub.notify({ kind: 'board', change: { kind: 'deleted', threadID: OTHER_ID } });

    expect(await runDurableObjectAlarm(stub)).toBe(true);
    await settle();

    expect(client.frames().map((frame) => JSON.parse(frame) as unknown)).toEqual([{ type: 'threads', upserted: [thread(THREAD_ID, 2)], deleted: [OTHER_ID] }]);
    expect(await runInDurableObject(stub, async (_instance: RoomDO, state) => state.storage.get('pending'))).toBeUndefined();
  });

  it('flushes a batch rebuilt from storage (after hibernation)', async () => {
    const stub = room('board');
    const client = await open(stub);
    await runInDurableObject(stub, async (_instance: RoomDO, state) => {
      await state.storage.put('pending', [{ kind: 'upsert', thread: thread(THREAD_ID, 9) }]);
      await state.storage.setAlarm(Date.now() + 60_000);
    });

    expect(await runDurableObjectAlarm(stub)).toBe(true);
    await settle();

    expect(client.frames().map((frame) => JSON.parse(frame) as unknown)).toEqual([{ type: 'threads', upserted: [thread(THREAD_ID, 9)], deleted: [] }]);
  });

  it('sends nothing on an alarm with nothing pending', async () => {
    const stub = room('board');
    const client = await open(stub);
    await runInDurableObject(stub, async (_instance: RoomDO, state) => state.storage.setAlarm(Date.now() + 60_000));

    await runDurableObjectAlarm(stub);
    await settle();

    expect(client.frames()).toEqual([]);
  });

  it('never sends a deleted thread again: a late retried upsert after the flush is dropped', async () => {
    const stub = room('board');
    const client = await open(stub);
    await stub.notify({ kind: 'board', change: { kind: 'deleted', threadID: THREAD_ID } });
    expect(await runDurableObjectAlarm(stub)).toBe(true);

    await stub.notify({ kind: 'board', change: { kind: 'upsert', thread: thread(THREAD_ID, 7) } });
    await runDurableObjectAlarm(stub);
    await settle();

    expect(client.frames().map((frame) => JSON.parse(frame) as unknown)).toEqual([{ type: 'threads', upserted: [], deleted: [THREAD_ID] }]);
    expect(await runInDurableObject(stub, async (_instance: RoomDO, state) => state.storage.get('deleted'))).toEqual([THREAD_ID]);
  });

  it('sends boardDeleted to every socket at once, without batching or storing it', async () => {
    const stub = room('board');
    const first = await open(stub);
    const second = await open(stub, upgradeAs('ws:bob@example.com'));

    await stub.notify({ kind: 'boardDeleted' });
    await settle();

    expect([first.frames(), second.frames()]).toEqual([['{"type":"boardDeleted"}'], ['{"type":"boardDeleted"}']]);
    const stored = await runInDurableObject(stub, async (_instance: RoomDO, state) => ({ pending: await state.storage.get('pending'), alarm: await state.storage.getAlarm() }));
    expect(stored).toEqual({ pending: undefined, alarm: null });
  });
});
