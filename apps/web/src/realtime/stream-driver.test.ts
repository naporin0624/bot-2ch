import { HEARTBEAT_IDLE_MS, HEARTBEAT_TIMEOUT_MS, PERIODIC_PULL_MS, RECONNECT_BASE_MS } from '@bot-2ch/domain/thread-stream';
import { describe, expect, it, vi } from 'vitest';
import { createStreamDriver } from './stream-driver';
import type { PullOutcome } from './stream-driver';
import { FakeSocket } from './fake-socket.fixture';
import type { BoardRoomFrame } from '../server/services/realtime/wire';

/** A manual clock: timers run only when the test advances. */
const fakeClock = () => {
  let now = 0;
  let timers: readonly { readonly at: number; readonly run: () => void; readonly id: number }[] = [];
  let ids = 0;
  const setTimer = (ms: number, run: () => void) => {
    ids += 1;
    const id = ids;
    timers = [...timers, { at: now + ms, run, id }];
    return () => {
      timers = timers.filter((t) => t.id !== id);
    };
  };
  const advance = (ms: number) => {
    const until = now + ms;
    for (;;) {
      const due = timers.filter((t) => t.at <= until).toSorted((a, b) => a.at - b.at)[0];
      if (due === undefined) break;
      timers = timers.filter((t) => t !== due);
      now = due.at;
      due.run();
    }
    now = until;
  };
  return { setTimer, advance, pending: () => timers.map((t) => t.at - now) };
};

type Deferred = { readonly afterNo: number; readonly signal: AbortSignal; readonly resolve: (outcome: PullOutcome) => void; readonly reject: (error: Error) => void };
type Reread = { readonly no: number; readonly signal: AbortSignal; readonly resolve: () => void; readonly reject: (error: Error) => void };

const setup = (initialLastNo = 10) => {
  let sockets: readonly FakeSocket[] = [];
  let pulls: readonly Deferred[] = [];
  const clock = fakeClock();
  let rereads: readonly Reread[] = [];
  let messages: readonly BoardRoomFrame[] = [];
  let microtasks: readonly (() => void)[] = [];
  const driver = createStreamDriver<FakeSocket>({
    url: () => 'wss://bbs.example/ws/threads/x',
    initialLastNo,
    openSocket: (url) => {
      const socket = new FakeSocket(url);
      sockets = [...sockets, socket];
      return socket;
    },
    setTimer: clock.setTimer,
    defer: (run) => {
      microtasks = [...microtasks, run];
    },
    jitter: () => 0.5,
    pull: async (afterNo, signal) =>
      new Promise<PullOutcome>((resolve, reject) => {
        pulls = [...pulls, { afterNo, signal, resolve, reject }];
      }),
    applyFrame: (frame) => {
      messages = [...messages, frame];
    },
    reread: async (no, signal) =>
      new Promise<void>((resolve, reject) => {
        rereads = [...rereads, { no, signal, resolve, reject }];
      }),
  });
  /** Runs the microtasks queued so far (the StrictMode teardown). */
  const drain = () => {
    const running = microtasks;
    microtasks = [];
    for (const run of running) run();
  };
  return { driver, clock, drain, sockets: () => sockets, pulls: () => pulls, rereads: () => rereads, messages: () => messages };
};

const flush = async () => {
  for (let i = 0; i < 5; i += 1) await Promise.resolve();
};

describe('createStreamDriver', () => {
  it('dials on start, then pulls after=lastSeenNo once the socket opens (subscribe first, pull after)', () => {
    const { driver, sockets, pulls } = setup(10);

    driver.start();
    expect(sockets().map((s) => s.url)).toEqual(['wss://bbs.example/ws/threads/x']);
    expect(pulls()).toEqual([]);

    sockets()[0]?.fire('open');
    expect(pulls().map((p) => p.afterNo)).toEqual([10]);
    expect(driver.getState().phase.kind).toBe('open');
  });

  it('applies a pulled page and stays single-flight under signals', async () => {
    const { driver, sockets, pulls } = setup(10);
    driver.start();
    sockets()[0]?.fire('open');

    sockets()[0]?.fire('message', '{"type":"posted","lastNo":14}');
    expect(pulls()).toHaveLength(1);

    pulls()[0]?.resolve({ lastNo: 12, hasMore: false });
    await flush();
    expect(driver.getState().lastSeenNo).toBe(12);
    expect(pulls().map((p) => p.afterNo)).toEqual([10, 12]);

    pulls()[1]?.resolve({ lastNo: 14, hasMore: false });
    await flush();
    expect(driver.getState()).toMatchObject({ lastSeenNo: 14, targetNo: 14, pull: { kind: 'idle' } });
  });

  it('ignores frames that are not signals (pong, garbage)', () => {
    const { driver, sockets, pulls } = setup(10);
    driver.start();
    sockets()[0]?.fire('open');
    pulls()[0]?.resolve({ hasMore: false });

    sockets()[0]?.fire('message', 'pong');
    sockets()[0]?.fire('message', '{"type":"posted","lastNo":"x"}');

    expect(driver.getState().targetNo).toBe(10);
  });

  it('hands board frames to the cache without pulling', async () => {
    const { driver, sockets, pulls, messages } = setup(0);
    driver.start();
    sockets()[0]?.fire('open');
    pulls()[0]?.resolve({ hasMore: false });
    await flush();

    sockets()[0]?.fire('message', '{"type":"threads","upserted":[],"deleted":[]}');

    expect(messages()).toEqual([{ type: 'threads', upserted: [], deleted: [] }]);
    expect(pulls()).toHaveLength(1);
  });

  it('hands a boardDeleted frame to the cache like any board frame', async () => {
    const { driver, sockets, pulls, messages } = setup(0);
    driver.start();
    sockets()[0]?.fire('open');
    pulls()[0]?.resolve({ hasMore: false });
    await flush();

    sockets()[0]?.fire('message', '{"type":"boardDeleted"}');

    expect(messages()).toEqual([{ type: 'boardDeleted' }]);
  });

  it('reconnects with full-jitter backoff after a drop', () => {
    const { driver, sockets, clock } = setup();
    driver.start();
    sockets()[0]?.fire('open');

    sockets()[0]?.fire('close');
    expect(driver.getState().phase.kind).toBe('backoff');
    expect(clock.pending()).toContain(Math.floor(0.5 * RECONNECT_BASE_MS));

    clock.advance(Math.floor(0.5 * RECONNECT_BASE_MS));
    expect(sockets()).toHaveLength(2);
    expect(sockets()[0]?.listening()).toBe(0);
  });

  it('closes the socket while hidden and dials again when visible', () => {
    const { driver, sockets } = setup();
    driver.start();
    sockets()[0]?.fire('open');

    driver.dispatch({ kind: 'hidden' });
    expect(sockets()[0]?.closed).toBe(true);
    expect(sockets()[0]?.listening()).toBe(0);

    driver.dispatch({ kind: 'visible' });
    expect(sockets()).toHaveLength(2);
  });

  it(`pulls every ${PERIODIC_PULL_MS / 1000} s, and a signal defers the next pull by one period`, async () => {
    const { driver, sockets, pulls, clock } = setup(10);
    driver.start();
    sockets()[0]?.fire('open');
    pulls()[0]?.resolve({ hasMore: false });
    await flush();

    clock.advance(HEARTBEAT_IDLE_MS);
    sockets()[0]?.fire('message', 'pong');
    clock.advance(PERIODIC_PULL_MS - 1000 - HEARTBEAT_IDLE_MS);
    sockets()[0]?.fire('message', '{"type":"posted","lastNo":3}');
    clock.advance(1000);
    expect(pulls()).toHaveLength(1);

    clock.advance(PERIODIC_PULL_MS - 1);
    expect(pulls()).toHaveLength(1);
    clock.advance(1);
    expect(pulls()).toHaveLength(2);
  });

  it('keeps the pending timers bounded however many frames arrive', async () => {
    const { driver, sockets, pulls, clock } = setup(10);
    driver.start();
    sockets()[0]?.fire('open');
    pulls()[0]?.resolve({ hasMore: false });
    await flush();

    for (let i = 0; i < 1000; i += 1) sockets()[0]?.fire('message', '{"type":"posted","lastNo":3}');
    expect(clock.pending()).toHaveLength(2);
    clock.advance(PERIODIC_PULL_MS);
    expect(clock.pending()).toHaveLength(2);
  });

  it('retries a failed pull after a lag backoff', async () => {
    const { driver, sockets, pulls, clock } = setup(10);
    driver.start();
    sockets()[0]?.fire('open');

    pulls()[0]?.reject(new Error('503'));
    await flush();
    expect(driver.getState().pull.kind).toBe('lagging');

    clock.advance(Math.floor(0.5 * RECONNECT_BASE_MS));
    expect(pulls().map((p) => p.afterNo)).toEqual([10, 10]);
  });

  it('dispose closes the socket, cancels timers and aborts the pull; late results change nothing', async () => {
    const { driver, sockets, pulls, clock } = setup(10);
    driver.start();
    sockets()[0]?.fire('open');

    driver.dispose();
    expect(sockets()[0]?.closed).toBe(true);
    expect(sockets()[0]?.listening()).toBe(0);
    expect(pulls()[0]?.signal.aborted).toBe(true);
    expect(clock.pending()).toEqual([]);

    pulls()[0]?.resolve({ lastNo: 20, hasMore: false });
    await flush();
    expect(driver.getState().lastSeenNo).toBe(10);
  });

  it('runs effects in order: close the discarded socket before dialing again', () => {
    const order = vi.fn<(step: string) => void>();
    let sockets: readonly FakeSocket[] = [];
    const clock = fakeClock();
    const driver = createStreamDriver<FakeSocket>({
      url: () => 'wss://x/ws',
      initialLastNo: 0,
      defer: () => undefined,
      applyFrame: () => undefined,
      reread: async () => undefined,
      openSocket: (url) => {
        order(`open ${sockets.length}`);
        const socket = new FakeSocket(url);
        socket.close = () => order(`close ${sockets.indexOf(socket)}`);
        sockets = [...sockets, socket];
        return socket;
      },
      setTimer: clock.setTimer,
      jitter: () => 0,
      pull: async () => ({ hasMore: false }),
    });
    driver.start();

    driver.dispatch({ kind: 'hidden' });
    driver.dispatch({ kind: 'visible' });

    expect(order.mock.calls.map(([step]) => step)).toEqual(['open 0', 'close 0', 'open 1']);
  });

  it('keeps pulling every period without any signal', async () => {
    const { driver, sockets, pulls, clock } = setup(10);
    driver.start();
    sockets()[0]?.fire('open');
    pulls()[0]?.resolve({ hasMore: false });
    await flush();

    clock.advance(PERIODIC_PULL_MS);
    expect(pulls()).toHaveLength(2);
    pulls()[1]?.resolve({ hasMore: false });
    await flush();

    clock.advance(PERIODIC_PULL_MS);
    expect(pulls()).toHaveLength(3);
  });

  it('does not abort a pull that already finished when disposed', async () => {
    const { driver, sockets, pulls } = setup(10);
    driver.start();
    sockets()[0]?.fire('open');
    pulls()[0]?.resolve({ hasMore: false });
    await flush();

    driver.dispose();

    expect(pulls()[0]?.signal.aborted).toBe(false);
  });

  it('re-applies board frames that came during a refetch once it lands', async () => {
    const { driver, sockets, pulls, messages } = setup(0);
    driver.start();
    sockets()[0]?.fire('open');
    const frame = '{"type":"threads","upserted":[],"deleted":[]}';

    sockets()[0]?.fire('message', frame);
    expect(messages()).toHaveLength(1);
    pulls()[0]?.resolve({ hasMore: false });
    await flush();

    expect(messages()).toHaveLength(2);
  });

  it('re-reads a deleted post, retrying a failed read with backoff', async () => {
    const { driver, sockets, rereads, clock } = setup(10);
    driver.start();
    sockets()[0]?.fire('open');

    sockets()[0]?.fire('message', '{"type":"deleted","no":3}');
    expect(rereads().map((r) => r.no)).toEqual([3]);

    rereads()[0]?.reject(new Error('503'));
    await flush();
    expect(driver.getState().rereads).toEqual([{ no: 3, retries: 1, step: { kind: 'waiting', delayMs: Math.floor(0.5 * RECONNECT_BASE_MS), timer: 'started' } }]);

    clock.advance(Math.floor(0.5 * RECONNECT_BASE_MS));
    expect(rereads().map((r) => r.no)).toEqual([3, 3]);
    rereads()[1]?.resolve();
    await flush();
    expect(driver.getState().rereads).toEqual([]);
  });

  it('ends a re-read the hook settled (a 404 included) without a retry timer', async () => {
    const { driver, sockets, rereads, clock } = setup(10);
    driver.start();
    sockets()[0]?.fire('open');
    sockets()[0]?.fire('message', '{"type":"deleted","no":3}');
    const timers = clock.pending().length;

    rereads()[0]?.resolve();
    await flush();

    expect(driver.getState().rereads).toEqual([]);
    expect(clock.pending()).toHaveLength(timers);
    clock.advance(RECONNECT_BASE_MS);
    expect(rereads().map((r) => r.no)).toEqual([3]);
  });

  it('aborts a re-read on dispose and ignores its late result', async () => {
    const { driver, sockets, rereads } = setup(10);
    driver.start();
    sockets()[0]?.fire('open');
    sockets()[0]?.fire('message', '{"type":"deleted","no":3}');

    driver.dispose();
    expect(rereads()[0]?.signal.aborted).toBe(true);
    rereads()[0]?.resolve();
    await flush();

    expect(driver.getState().rereads).toEqual([{ no: 3, retries: 0, step: { kind: 'inflight' } }]);
  });

  describe('StrictMode (terminate / cancelTerminate)', () => {
    it('keeps the socket when the next mount cancels the teardown', () => {
      const { driver, sockets, drain } = setup();
      driver.start();
      sockets()[0]?.fire('open');

      driver.terminate();
      driver.cancelTerminate('visible');
      driver.start();
      drain();

      expect(sockets()).toHaveLength(1);
      expect(sockets()[0]?.closed).toBe(false);
      expect(driver.getState().life).toEqual({ kind: 'running' });
    });

    it('releases everything in the microtask after an unmount that stays', () => {
      const { driver, sockets, drain, clock } = setup();
      driver.start();
      sockets()[0]?.fire('open');

      driver.terminate();
      expect(sockets()[0]?.closed).toBe(false);
      drain();

      expect(sockets()[0]?.closed).toBe(true);
      expect(clock.pending()).toEqual([]);
    });

    it('drops the late results of the released stream after it starts over', async () => {
      const { driver, sockets, drain, pulls, rereads } = setup(10);
      driver.start();
      sockets()[0]?.fire('open');
      sockets()[0]?.fire('message', '{"type":"deleted","no":3}');
      driver.terminate();
      drain();
      driver.cancelTerminate('visible');
      sockets()[1]?.fire('open');
      sockets()[1]?.fire('message', '{"type":"deleted","no":3}');

      pulls()[0]?.resolve({ lastNo: 20, hasMore: false });
      rereads()[0]?.resolve();
      await flush();

      expect(driver.getState()).toMatchObject({ lastSeenNo: 10, pull: { kind: 'inflight', afterNo: 10 }, rereads: [{ no: 3, retries: 0, step: { kind: 'inflight' } }] });
    });

    it('does not abort a re-read that already finished when disposed', async () => {
      const { driver, sockets, rereads } = setup(10);
      driver.start();
      sockets()[0]?.fire('open');
      sockets()[0]?.fire('message', '{"type":"deleted","no":3}');
      rereads()[0]?.resolve();
      await flush();

      driver.dispose();

      expect(rereads()[0]?.signal.aborted).toBe(false);
    });

    it('starts over on a mount after the teardown (React Activity)', () => {
      const { driver, sockets, drain, pulls } = setup(10);
      driver.start();
      sockets()[0]?.fire('open');
      driver.terminate();
      drain();

      driver.cancelTerminate('visible');
      expect(sockets()).toHaveLength(2);
      sockets()[1]?.fire('open');
      expect(pulls().map((p) => p.afterNo)).toEqual([10, 10]);
    });
  });

  describe('heartbeat (half-open sockets)', () => {
    it('pings after a quiet interval and keeps the socket when the pong comes back', () => {
      const { driver, clock, sockets } = setup();
      driver.start();
      sockets()[0]?.fire('open');

      clock.advance(HEARTBEAT_IDLE_MS - 1);
      expect(sockets()[0]?.sent).toEqual([]);
      clock.advance(1);
      expect(sockets()[0]?.sent).toEqual(['ping']);

      sockets()[0]?.fire('message', 'pong');
      clock.advance(HEARTBEAT_TIMEOUT_MS);
      expect(sockets()[0]?.closed).toBe(false);
      expect(driver.getState().phase.kind).toBe('open');
      clock.advance(HEARTBEAT_IDLE_MS - HEARTBEAT_TIMEOUT_MS);
      expect(sockets()[0]?.sent).toEqual(['ping', 'ping']);
    });

    it('treats any frame as a sign of life and pushes the next ping back', () => {
      const { driver, clock, sockets } = setup();
      driver.start();
      sockets()[0]?.fire('open');

      clock.advance(HEARTBEAT_IDLE_MS - 1);
      sockets()[0]?.fire('message', JSON.stringify({ type: 'posted', lastNo: 10 }));
      clock.advance(HEARTBEAT_IDLE_MS - 1);
      expect(sockets()[0]?.sent).toEqual([]);
    });

    it('ignores a heartbeat timer a frame made stale (it fires late)', () => {
      const { driver, clock, sockets } = setup();
      driver.start();
      sockets()[0]?.fire('open');

      clock.advance(HEARTBEAT_IDLE_MS);
      sockets()[0]?.fire('message', 'pong');
      clock.advance(HEARTBEAT_TIMEOUT_MS);

      expect(sockets()[0]?.closed).toBe(false);
      expect(driver.getState().phase).toMatchObject({ kind: 'open', heartbeat: { kind: 'quiet', seq: 2 } });
    });

    it('closes and redials when no frame answers the ping in time', () => {
      const { driver, clock, sockets } = setup();
      driver.start();
      sockets()[0]?.fire('open');

      clock.advance(HEARTBEAT_IDLE_MS);
      clock.advance(HEARTBEAT_TIMEOUT_MS - 1);
      expect(sockets()[0]?.closed).toBe(false);
      clock.advance(1);

      expect(sockets()[0]?.closed).toBe(true);
      expect(sockets()[0]?.listening()).toBe(0);
      expect(driver.getState().phase.kind).toBe('backoff');
      clock.advance(RECONNECT_BASE_MS);
      expect(sockets()).toHaveLength(2);
    });

    it('stops the heartbeat of a socket the automaton closes (the tab was hidden)', () => {
      const { driver, clock, sockets } = setup();
      driver.start();
      sockets()[0]?.fire('open');

      driver.dispatch({ kind: 'hidden' });
      clock.advance(HEARTBEAT_IDLE_MS + HEARTBEAT_TIMEOUT_MS);

      expect(sockets()[0]?.sent).toEqual([]);
      expect(sockets()).toHaveLength(1);
    });

    it('does not ping before the socket opens, nor after it dropped or the driver was disposed', () => {
      const { driver, clock, sockets } = setup();
      driver.start();
      clock.advance(HEARTBEAT_IDLE_MS + HEARTBEAT_TIMEOUT_MS);
      expect(sockets()[0]?.sent).toEqual([]);

      sockets()[0]?.fire('open');
      sockets()[0]?.fire('close');
      clock.advance(HEARTBEAT_IDLE_MS + HEARTBEAT_TIMEOUT_MS);
      expect(sockets()[0]?.sent).toEqual([]);

      sockets().at(-1)?.fire('open');
      driver.dispose();
      clock.advance(HEARTBEAT_IDLE_MS + HEARTBEAT_TIMEOUT_MS);
      expect(sockets().at(-1)?.sent).toEqual([]);
    });
  });
});
