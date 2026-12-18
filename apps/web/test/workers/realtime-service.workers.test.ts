import type { BoardSlug, PostNo, ThreadID } from '@bot-2ch/domain/model';
import { env } from 'cloudflare:workers';
import { okAsync } from 'neverthrow';
import { describe, expect, it } from 'vitest';
import { makeRealtimeService } from '../../src/server/services/realtime/index';

// RealtimeService against the real ROOM binding: stubs come from env.ROOM.getByName with retry options.

const THREAD_ID = '01JFZ8Y3X5K7M9N0P1Q2R3S4TC' as ThreadID;

const service = () => {
  let waited: readonly Promise<unknown>[] = [];
  const realtime = makeRealtimeService({
    room: env.ROOM,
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

const upgrade = () => new Request('https://bbs.example/ws/threads/x', { headers: { upgrade: 'websocket', origin: 'https://bbs.example', 'cf-connecting-ip': '203.0.113.9' } });

describe('RealtimeService with the Room DO', () => {
  it('upgrades through the room and delivers a posted signal to the socket', async () => {
    const { realtime, settle } = service();
    const connected = await realtime.connect({ kind: 'thread', threadID: THREAD_ID }, upgrade());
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

    const result = await realtime.connect({ kind: 'board', board: 'news' as BoardSlug }, request);

    expect(result.isErr() && result.error.code).toBe('FORBIDDEN');
  });
});
