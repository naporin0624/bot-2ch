import { ForbiddenError, RateLimitedError, RealtimeUnavailableError } from '@bot-2ch/domain/errors';
import type { PostNo, Principal } from '@bot-2ch/domain/model';
import { err, errAsync, ok, okAsync } from 'neverthrow';
import { StorageUnavailableError } from '@bot-2ch/domain/errors';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SLUG, THREAD_ID, thread } from '../../domain.fixture';
import { ADMISSION_RETRY_AFTER_MS, ROOM_TAG_HEADER } from './admission';
import { makeRealtimeService, retryAfterMs, ROOM_RETRY } from './index';
import type { RealtimeDeps, RoomNamespace, RoomStub } from './index';

const ALICE = 'alice@example.com' as Principal;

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
    const service = makeRealtimeService({ environment: 'production', room: room.namespace, waitUntil: later.waitUntil, allowConnection: () => okAsync(true) });

    expect(await service.notify({ kind: 'posted', threadID: THREAD_ID, lastNo: 3 as PostNo })).toEqual(ok(undefined));
    expect(await later.settle()).toBe(1);
    expect(room.calls()).toEqual([{ name: `thread:${THREAD_ID}`, options: ROOM_RETRY }]);
    expect(room.notify).toHaveBeenCalledWith({ kind: 'posted', lastNo: 3 });
  });

  it('sends a bump to the board room', async () => {
    const room = fakeRoom();
    const later = fakeWaitUntil();

    await makeRealtimeService({ environment: 'production', room: room.namespace, waitUntil: later.waitUntil, allowConnection: () => okAsync(true) }).notify({ kind: 'threadBumped', thread });
    await later.settle();

    expect(room.calls()).toEqual([{ name: `board:${SLUG}`, options: ROOM_RETRY }]);
    expect(room.notify).toHaveBeenCalledWith({ kind: 'board', change: { kind: 'upsert', thread } });
  });

  it('sends a deletion to the thread room', async () => {
    const room = fakeRoom();
    const later = fakeWaitUntil();

    await makeRealtimeService({ environment: 'production', room: room.namespace, waitUntil: later.waitUntil, allowConnection: () => okAsync(true) }).notify({
      kind: 'postDeleted',
      threadID: THREAD_ID,
      no: 1 as PostNo,
    });

    expect(await later.settle()).toBe(1);
    expect(room.calls()).toEqual([{ name: `thread:${THREAD_ID}`, options: ROOM_RETRY }]);
    expect(room.notify).toHaveBeenCalledWith({ kind: 'deleted', no: 1 });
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

    expect(
      await makeRealtimeService({ environment: 'production', room: fakeRoom(stub).namespace, waitUntil: later.waitUntil, allowConnection: () => okAsync(true) }).notify({
        kind: 'posted',
        threadID: THREAD_ID,
        lastNo: 3 as PostNo,
      }),
    ).toEqual(ok(undefined));
    await later.settle();

    expect(log).toHaveBeenCalledWith('[realtime.notify]', `thread:${THREAD_ID}`, expect.any(RealtimeUnavailableError));
    expect(log.mock.calls[0]?.[2]).toHaveProperty('cause', expect.any(Error));
  });
});

describe('RealtimeService.connect', () => {
  const service = (stub: Partial<RoomStub> = {}, allow: RealtimeDeps['allowConnection'] = () => okAsync(true), environment = 'production') => {
    const room = fakeRoom(stub);
    return { room, service: makeRealtimeService({ environment, room: room.namespace, waitUntil: fakeWaitUntil().waitUntil, allowConnection: allow }) };
  };

  it('rate-limits connection attempts per verified principal across all rooms before touching a room', async () => {
    const keys: string[] = [];
    const { room, service: realtime } = service({}, (key) => {
      keys.push(key);
      return okAsync(false);
    });
    const request = new Request('https://bbs.example/ws/boards/news', { headers: { upgrade: 'websocket', origin: 'https://bbs.example' } });

    expect(await realtime.connect({ kind: 'board', board: SLUG }, request, ALICE)).toEqual(err(new RateLimitedError(ADMISSION_RETRY_AFTER_MS)));
    expect(keys).toEqual(['ws:alice@example.com']);
    expect(room.calls()).toEqual([]);
  });

  it.each<{ name: string; environment: string; principal: Principal | undefined; key: string }>([
    { name: 'development spends one shared bucket', environment: 'development', principal: ALICE, key: 'ws:dev' },
    { name: 'no principal outside development spends the shared unverified bucket', environment: 'production', principal: undefined, key: 'ws:unverified' },
  ])('$name', async ({ environment, principal, key }) => {
    const allow = vi.fn<RealtimeDeps['allowConnection']>(() => okAsync(true));
    const { room, service: realtime } = service({}, allow, environment);

    await realtime.connect({ kind: 'board', board: SLUG }, upgrade(), principal);

    expect(allow).toHaveBeenCalledExactlyOnceWith(key);
    expect(room.fetch.mock.calls[0]?.[0].headers.get(ROOM_TAG_HEADER)).toBe(key);
  });

  it('lets the attempt through when the limiter itself fails (fail open, the room still caps sockets)', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { room, service: realtime } = service({}, () => errAsync(new StorageUnavailableError()));

    expect((await realtime.connect({ kind: 'board', board: SLUG }, upgrade(), ALICE)).map((res) => res.status)).toEqual(ok(200));
    expect(room.calls()).toHaveLength(1);
    expect(error).toHaveBeenCalledWith('[realtime.connect] rate limit unavailable', expect.any(StorageUnavailableError));
    error.mockRestore();
  });

  it('does not count a refused origin or a plain request against the limit', async () => {
    const allow = vi.fn<RealtimeDeps['allowConnection']>(() => okAsync(true));
    const { service: realtime } = service({}, allow);

    await realtime.connect({ kind: 'board', board: SLUG }, upgrade('https://evil.example'), ALICE);
    await realtime.connect({ kind: 'board', board: SLUG }, new Request('https://bbs.example/ws/boards/news', { headers: { origin: 'https://bbs.example' } }), ALICE);

    expect(allow).not.toHaveBeenCalled();
  });

  it('forwards a same-origin upgrade to the room', async () => {
    const { room, service: realtime } = service();
    const request = upgrade();

    const result = await realtime.connect({ kind: 'board', board: SLUG }, request, ALICE);

    expect(result.map((res) => res.status)).toEqual(ok(200));
    expect(room.calls()).toEqual([{ name: `board:${SLUG}`, options: ROOM_RETRY }]);
    const forwarded = room.fetch.mock.calls[0]?.[0];
    expect(forwarded?.url).toBe(request.url);
    expect(forwarded?.headers.get('upgrade')).toBe('websocket');
    expect(forwarded?.headers.get(ROOM_TAG_HEADER)).toBe('ws:alice@example.com');
  });

  it('replaces a room tag the client sent, so it cannot pick its own bucket', async () => {
    const { room, service: realtime } = service();
    const request = new Request('https://bbs.example/ws/boards/news', { headers: { upgrade: 'websocket', origin: 'https://bbs.example', [ROOM_TAG_HEADER]: 'ws:fresh-bucket' } });

    await realtime.connect({ kind: 'board', board: SLUG }, request, ALICE);

    expect(room.fetch.mock.calls[0]?.[0].headers.get(ROOM_TAG_HEADER)).toBe('ws:alice@example.com');
  });

  it('refuses another origin before touching the room', async () => {
    const { room, service: realtime } = service();

    expect(await realtime.connect({ kind: 'thread', threadID: THREAD_ID }, upgrade('https://evil.example'), ALICE)).toEqual(err(new ForbiddenError('websocket origin')));
    expect(room.calls()).toEqual([]);
  });

  it('answers 426 to a request that is not an upgrade', async () => {
    const { room, service: realtime } = service();
    const request = new Request('https://bbs.example/ws/boards/news', { headers: { origin: 'https://bbs.example' } });

    const result = await realtime.connect({ kind: 'board', board: SLUG }, request, ALICE);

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

    expect(await realtime.connect({ kind: 'board', board: SLUG }, upgrade(), ALICE)).toEqual(err(new RateLimitedError(12_000)));
  });

  it('maps an unreachable room to RealtimeUnavailableError', async () => {
    const { service: realtime } = service({ fetch: async () => Promise.reject(new Error('down')) });

    expect(await realtime.connect({ kind: 'board', board: SLUG }, upgrade(), ALICE)).toEqual(err(expect.any(RealtimeUnavailableError)));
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
