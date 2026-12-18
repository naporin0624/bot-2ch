import { ForbiddenError, RateLimitedError, RealtimeUnavailableError } from '@bot-2ch/domain/errors';
import type { PostNo } from '@bot-2ch/domain/model';
import { err, ok } from 'neverthrow';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SLUG, THREAD_ID, thread } from '../../domain.fixture';
import { ADMISSION_RETRY_AFTER_MS } from './admission';
import { makeRealtimeService, retryAfterMs, ROOM_RETRY } from './index';
import type { RoomNamespace, RoomStub } from './index';

type Call = { readonly name: string; readonly options: unknown };

/** A fake ROOM namespace recording getByName and the stub calls. */
const fakeRoom = (stub: Partial<RoomStub> = {}) => {
  let calls: readonly Call[] = [];
  const notify = vi.fn<RoomStub['notify']>(async () => undefined);
  const fetch = vi.fn<RoomStub['fetch']>(async () => new Response('upgraded', { status: 200 }));
  const namespace: RoomNamespace = {
    getByName: (name, options) => {
      calls = [...calls, { name, options }];
      return { notify, fetch, ...stub };
    },
  };
  return { namespace, notify, fetch, calls: () => calls };
};

const fakeWaitUntil = () => {
  let waited: readonly Promise<unknown>[] = [];
  return {
    waitUntil: (promise: Promise<unknown>) => {
      waited = [...waited, promise];
    },
    settle: async () => {
      for (const promise of waited) await promise;
      return waited.length;
    },
  };
};

const upgrade = (origin = 'https://bbs.example') => new Request('https://bbs.example/ws/boards/news', { headers: { upgrade: 'websocket', origin } });

afterEach(() => {
  vi.restoreAllMocks();
});

describe('ROOM_RETRY', () => {
  it('lets the runtime retry 4 times within 5 s (design spec 2.3)', () => {
    expect(ROOM_RETRY).toEqual({ retry: { maxRetries: 4, timeoutMs: 5000 } });
  });
});

describe('RealtimeService.notify', () => {
  it('sends posted to the thread room through waitUntil and answers at once', async () => {
    const room = fakeRoom();
    const later = fakeWaitUntil();
    const service = makeRealtimeService({ room: room.namespace, waitUntil: later.waitUntil });

    expect(await service.notify({ kind: 'posted', threadID: THREAD_ID, lastNo: 3 as PostNo })).toEqual(ok(undefined));
    expect(await later.settle()).toBe(1);
    expect(room.calls()).toEqual([{ name: `thread:${THREAD_ID}`, options: ROOM_RETRY }]);
    expect(room.notify).toHaveBeenCalledWith({ kind: 'posted', lastNo: 3 });
  });

  it('sends a bump to the board room', async () => {
    const room = fakeRoom();
    const later = fakeWaitUntil();

    await makeRealtimeService({ room: room.namespace, waitUntil: later.waitUntil }).notify({ kind: 'threadBumped', thread });
    await later.settle();

    expect(room.calls()).toEqual([{ name: `board:${SLUG}`, options: ROOM_RETRY }]);
    expect(room.notify).toHaveBeenCalledWith({ kind: 'board', change: { kind: 'upsert', thread } });
  });

  it('sends nothing for a signal no room hears', async () => {
    const room = fakeRoom();
    const later = fakeWaitUntil();

    await makeRealtimeService({ room: room.namespace, waitUntil: later.waitUntil }).notify({ kind: 'postDeleted', threadID: THREAD_ID, no: 1 as PostNo });

    expect(await later.settle()).toBe(0);
    expect(room.calls()).toEqual([]);
  });

  it.each<{ name: string; stub: Partial<RoomStub> }>([
    { name: 'rejects', stub: { notify: async () => Promise.reject(new Error('overloaded')) } },
    {
      name: 'throws',
      stub: {
        notify: () => {
          throw new Error('bad stub');
        },
      },
    },
  ])('logs a notify that finally $name, without failing the write', async ({ stub }) => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const later = fakeWaitUntil();

    expect(await makeRealtimeService({ room: fakeRoom(stub).namespace, waitUntil: later.waitUntil }).notify({ kind: 'posted', threadID: THREAD_ID, lastNo: 3 as PostNo })).toEqual(ok(undefined));
    await later.settle();

    expect(log).toHaveBeenCalledWith('[realtime.notify]', `thread:${THREAD_ID}`, expect.any(RealtimeUnavailableError));
    expect(log.mock.calls[0]?.[2]).toHaveProperty('cause', expect.any(Error));
  });
});

describe('RealtimeService.connect', () => {
  const service = (stub: Partial<RoomStub> = {}) => {
    const room = fakeRoom(stub);
    return { room, service: makeRealtimeService({ room: room.namespace, waitUntil: fakeWaitUntil().waitUntil }) };
  };

  it('forwards a same-origin upgrade to the room', async () => {
    const { room, service: realtime } = service();
    const request = upgrade();

    const result = await realtime.connect({ kind: 'board', board: SLUG }, request);

    expect(result.map((res) => res.status)).toEqual(ok(200));
    expect(room.calls()).toEqual([{ name: `board:${SLUG}`, options: ROOM_RETRY }]);
    expect(room.fetch).toHaveBeenCalledWith(request);
  });

  it('refuses another origin before touching the room', async () => {
    const { room, service: realtime } = service();

    expect(await realtime.connect({ kind: 'thread', threadID: THREAD_ID }, upgrade('https://evil.example'))).toEqual(err(new ForbiddenError('websocket origin')));
    expect(room.calls()).toEqual([]);
  });

  it('answers 426 to a request that is not an upgrade', async () => {
    const { room, service: realtime } = service();
    const request = new Request('https://bbs.example/ws/boards/news', { headers: { origin: 'https://bbs.example' } });

    const result = await realtime.connect({ kind: 'board', board: SLUG }, request);

    expect(result.map((res) => res.status)).toEqual(ok(426));
    expect(
      await result.match(
        async (res) => res.text(),
        () => 'failed',
      ),
    ).toBe('expected a WebSocket upgrade');
    expect(room.calls()).toEqual([]);
  });

  it('maps the room refusing a connection to RateLimitedError', async () => {
    const { service: realtime } = service({ fetch: async () => new Response(null, { status: 429, headers: { 'retry-after': '12' } }) });

    expect(await realtime.connect({ kind: 'board', board: SLUG }, upgrade())).toEqual(err(new RateLimitedError(12_000)));
  });

  it('maps an unreachable room to RealtimeUnavailableError', async () => {
    const { service: realtime } = service({ fetch: async () => Promise.reject(new Error('down')) });

    expect(await realtime.connect({ kind: 'board', board: SLUG }, upgrade())).toEqual(err(expect.any(RealtimeUnavailableError)));
  });
});

describe('retryAfterMs', () => {
  it.each<{ header: string | null; expected: number }>([
    { header: '12', expected: 12_000 },
    { header: '0', expected: 0 },
    { header: null, expected: ADMISSION_RETRY_AFTER_MS },
    { header: 'soon', expected: ADMISSION_RETRY_AFTER_MS },
    { header: '-3', expected: ADMISSION_RETRY_AFTER_MS },
  ])('$header → $expected', ({ header, expected }) => {
    expect(retryAfterMs(header)).toBe(expected);
  });
});
