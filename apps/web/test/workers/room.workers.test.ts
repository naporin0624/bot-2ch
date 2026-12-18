import { runInDurableObject } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { RoomDO } from '../../src/realtime/room';

// Spike (design spec §11, workers-sdk#16850): can vitest 5 + @cloudflare/vitest-plugin load and run the Room DO?

describe('RoomDO', () => {
  it('runs inside the Durable Object with SQLite-backed storage', async () => {
    const stub = env.ROOM.get(env.ROOM.idFromName('thread:01JFZ8Y3X5K7M9N0P1Q2R3S4TA'));

    const stored = await runInDurableObject(stub, async (instance: RoomDO, state) => {
      await state.storage.put('lastNo', 7);
      return { isRoom: instance instanceof RoomDO, lastNo: await state.storage.get<number>('lastNo'), sql: state.storage.sql.databaseSize > 0 };
    });

    expect(stored).toEqual({ isRoom: true, lastNo: 7, sql: true });
  });

  it('keeps storage per room name', async () => {
    const first = env.ROOM.get(env.ROOM.idFromName('board:news'));
    const second = env.ROOM.get(env.ROOM.idFromName('board:other'));

    await runInDurableObject(first, async (_instance: RoomDO, state) => state.storage.put('lastNo', 3));

    expect(await runInDurableObject(second, async (_instance: RoomDO, state) => state.storage.get<number>('lastNo'))).toBeUndefined();
  });
});
