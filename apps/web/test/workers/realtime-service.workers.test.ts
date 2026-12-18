import type { BoardSlug, PostNo, Principal, ThreadID } from '@bot-2ch/domain/model';
import { runInDurableObject } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { ok, okAsync } from 'neverthrow';
import { describe, expect, it } from 'vitest';
import type { RoomDO } from '../../src/realtime/room';
import { makeRealtimeService } from '../../src/server/services/realtime/index';

// RealtimeService against the real ROOM binding: stubs come from env.ROOM.getByName with retry options.

const THREAD_ID = '01JFZ8Y3X5K7M9N0P1Q2R3S4TC' as ThreadID;
const OTHER_THREAD = '01JFZ8Y3X5K7M9N0P1Q2R3S4TE' as ThreadID;
const ALICE = 'alice@example.com' as Principal;
const THIRD_THREAD = '01JFZ8Y3X5K7M9N0P1Q2R3S4TF' as ThreadID;

const service = () => {
  let waited: readonly Promise<unknown>[] = [];
  const realtime = makeRealtimeService({
    room: env.ROOM,
    environment: 'production',
    allowConnection: () => okAsync(true),
    waitUntil: (promise) => {
      waited = [...waited, promise];
    },
  });
  const settle = async () => {
    for (const promise of waited) await promise;
  };
  return { realtime, settle };
};

const upgrade = () => new Request('https://bbs.example/ws/threads/x', { headers: { upgrade: 'websocket', origin: 'https://bbs.example' } });

describe('RealtimeService with the Room DO', () => {
  it('upgrades through the room and delivers a posted signal to the socket', async () => {
    const { realtime, settle } = service();
    const connected = await realtime.connect({ kind: 'thread', threadID: THREAD_ID }, upgrade(), ALICE);
    const ws = connected.map((res) => res.webSocket)._unsafeUnwrap();
    if (ws === null) throw new Error('no websocket');
    let frames: readonly string[] = [];
    ws.addEventListener('message', (event) => {
      frames = [...frames, String(event.data)];
    });
    ws.accept();

    await realtime.notify({ kind: 'posted', threadID: THREAD_ID, lastNo: 4 as PostNo });
    await settle();
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(frames).toEqual(['{"type":"posted","lastNo":4}']);
  });

  it('refuses a cross-origin upgrade with ForbiddenError', async () => {
    const { realtime } = service();
    const request = new Request('https://bbs.example/ws/boards/news', { headers: { upgrade: 'websocket', origin: 'https://evil.example' } });

    const result = await realtime.connect({ kind: 'board', board: 'news' as BoardSlug }, request, ALICE);

    expect(result.isErr() && result.error.code).toBe('FORBIDDEN');
  });

  it('tags the socket in the room by the principal, not by what the client sent', async () => {
    const { realtime } = service();
    const request = new Request('https://bbs.example/ws/threads/x', { headers: { upgrade: 'websocket', origin: 'https://bbs.example', 'x-bot2ch-room-tag': 'ws:fresh' } });

    const connected = await realtime.connect({ kind: 'thread', threadID: OTHER_THREAD }, request, ALICE);
    connected.map((res) => res.webSocket?.accept());

    const tags = await runInDurableObject(env.ROOM.getByName(`thread:${OTHER_THREAD}`), async (_instance: RoomDO, state) => state.getWebSockets().map((ws) => state.getTags(ws)));
    expect(tags).toEqual([['ws:alice@example.com']]);
  });

  it('admits a non-ASCII principal (an internationalised email), tagged by its percent-encoded UTF-8', async () => {
    const { realtime } = service();

    const connected = await realtime.connect({ kind: 'thread', threadID: THIRD_THREAD }, upgrade(), 'ユ@example.com' as Principal);
    connected.map((res) => res.webSocket?.accept());

    expect(connected.map((res) => res.status)).toEqual(ok(101));
    const tags = await runInDurableObject(env.ROOM.getByName(`thread:${THIRD_THREAD}`), async (_instance: RoomDO, state) => state.getWebSockets().map((ws) => state.getTags(ws)));
    expect(tags).toEqual([['ws:%E3%83%A6@example.com']]);
  });
});
