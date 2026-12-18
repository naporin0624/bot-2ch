import { describe, expect, it } from 'vitest';
import { HEARTBEAT_IDLE_MS, HEARTBEAT_TIMEOUT_MS, PERIODIC_PULL_MS, RECONNECT_BASE_MS, RECONNECT_CAP_MS, backoffDelay, fx, initialStream, isVisible, transition } from './thread-stream';
import type { Heartbeat, Life, Reread, StreamEffect, StreamEvent, StreamPhase, StreamPull, StreamState, Ticker } from './thread-stream';

type Sock = { readonly id: number };
const sock: Sock = { id: 1 };
const other: Sock = { id: 2 };

const requestedDial = (attempt = 0): StreamPhase<Sock> => ({ kind: 'connecting', attempt, dial: { kind: 'requested' } });
const dialing = (attempt = 0, socket: Sock = sock): StreamPhase<Sock> => ({ kind: 'connecting', attempt, dial: { kind: 'dialing', socket } });
const beat = (seq = 0, timer: 'requested' | 'started' = 'started', kind: Heartbeat['kind'] = 'quiet', framed = false): Heartbeat =>
  kind === 'quiet' ? { kind, seq, timer, framed } : { kind, seq, timer };
const open = (socket: Sock = sock, heartbeat: Heartbeat = beat()): StreamPhase<Sock> => ({ kind: 'open', socket, heartbeat });
const backoff = (attempt = 0, delayMs = 100, timer: 'requested' | 'started' = 'started'): StreamPhase<Sock> => ({ kind: 'backoff', attempt, delayMs, timer });
const hidden: StreamPhase<Sock> = { kind: 'hidden' };

/** Board frames are strings here; the thread stream uses the same automaton with no frames. */
type Frame = string;
type Pull = StreamPull<Frame>;
type State = StreamState<Sock, Frame>;
type Event = StreamEvent<Sock, Frame>;
type Effect = StreamEffect<Sock, Frame>;

const idle: Pull = { kind: 'idle' };
const requested = (retries = 0): Pull => ({ kind: 'requested', retries });
const inflight = (afterNo = 5, followUp: 'none' | 'needed' = 'none', retries = 0, since: readonly Frame[] = []): Pull => ({ kind: 'inflight', afterNo, followUp, retries, since });
const lagging = (retries = 1, delayMs = 100, timer: 'requested' | 'started' = 'started'): Pull => ({ kind: 'lagging', retries, delayMs, timer });

const ticking = (seq = 0, timer: 'requested' | 'started' = 'started', bumped = false): Ticker => ({ seq, timer, bumped });
const running: Life = { kind: 'running' };

type Extra = { readonly ticker?: Ticker; readonly frames?: readonly Frame[]; readonly rereads?: readonly Reread[]; readonly life?: Life };

const st = (phase: StreamPhase<Sock>, pull: Pull = idle, lastSeenNo = 5, targetNo = 5, discard: readonly Sock[] = [], extra: Extra = {}): State => ({
  phase,
  lastSeenNo,
  targetNo,
  pull,
  discard,
  ticker: extra.ticker ?? ticking(),
  frames: extra.frames ?? [],
  rereads: extra.rereads ?? [],
  life: extra.life ?? running,
});

/** A signal bumps the started 45 s tick: its firing re-arms instead of pulling (no new timer per message). */
const restarted = { ticker: ticking(0, 'started', true) };

type Row = { readonly name: string; readonly state: State; readonly event: Event; readonly expected: State };
const run = (rows: readonly Row[]) =>
  it.each(rows)('$name', ({ state, event, expected }) => {
    expect(transition(state, event)).toEqual(expected);
  });

describe('backoffDelay (full jitter, base 500 ms, cap 30 s)', () => {
  it.each<{ attempt: number; jitter: number; expected: number }>([
    { attempt: 0, jitter: 0, expected: 0 },
    { attempt: 0, jitter: 0.5, expected: 250 },
    { attempt: 0, jitter: 0.999, expected: 499 },
    { attempt: 1, jitter: 0.5, expected: 500 },
    { attempt: 3, jitter: 0.5, expected: 2000 },
    { attempt: 5, jitter: 0.5, expected: 8000 },
    { attempt: 6, jitter: 0.5, expected: 15_000 },
    { attempt: 7, jitter: 0.5, expected: 15_000 },
    { attempt: 20, jitter: 0.999, expected: 29_970 },
  ])('attempt $attempt, jitter $jitter → $expected', ({ attempt, jitter, expected }) => {
    expect(backoffDelay(attempt, jitter)).toBe(expected);
  });

  it('uses the design constants', () => {
    expect([RECONNECT_BASE_MS, RECONNECT_CAP_MS, PERIODIC_PULL_MS, HEARTBEAT_IDLE_MS, HEARTBEAT_TIMEOUT_MS]).toEqual([500, 30_000, 45_000, 30_000, 10_000]);
  });
});

describe('initialStream', () => {
  it('requests a dial and the periodic tick from the SSR loader’s last no', () => {
    expect(initialStream<Sock, Frame>(12)).toEqual({
      phase: requestedDial(0),
      lastSeenNo: 12,
      targetNo: 12,
      pull: idle,
      discard: [],
      ticker: ticking(0, 'requested'),
      frames: [],
      rereads: [],
      life: running,
    });
  });
});

describe('isVisible', () => {
  it.each<{ phase: StreamPhase<Sock>; expected: boolean }>([
    { phase: requestedDial(), expected: true },
    { phase: dialing(), expected: true },
    { phase: open(), expected: true },
    { phase: backoff(), expected: true },
    { phase: hidden, expected: false },
  ])('$phase.kind → $expected', ({ phase, expected }) => {
    expect(isVisible(phase)).toBe(expected);
  });
});

describe('transition: dialed (the driver created the socket for `connect`)', () => {
  const dialed: Event = { kind: 'dialed', socket: sock };
  run([
    { name: 'a requested dial now holds its socket', state: st(requestedDial(2)), event: dialed, expected: st(dialing(2, sock)) },
    { name: 'a second socket while dialing is discarded', state: st(dialing(0, other)), event: dialed, expected: st(dialing(0, other), idle, 5, 5, [sock]) },
    { name: 'open discards it', state: st(open(other)), event: dialed, expected: st(open(other), idle, 5, 5, [sock]) },
    { name: 'backoff discards it', state: st(backoff()), event: dialed, expected: st(backoff(), idle, 5, 5, [sock]) },
    { name: 'hidden discards it', state: st(hidden), event: dialed, expected: st(hidden, idle, 5, 5, [sock]) },
  ]);
});

describe('transition: opened', () => {
  const opened = (socket: Sock = sock): Event => ({ kind: 'opened', socket });
  run([
    { name: 'the current dial opens, starts the heartbeat, then pulls (subscribe first)', state: st(dialing(2)), event: opened(), expected: st(open(sock, beat(0, 'requested')), requested()) },
    { name: 'with a pull in flight it marks a follow-up', state: st(dialing(), inflight()), event: opened(), expected: st(open(sock, beat(0, 'requested')), inflight(5, 'needed')) },
    { name: 'while lagging it pulls now and keeps the retry count', state: st(dialing(), lagging(3)), event: opened(), expected: st(open(sock, beat(0, 'requested')), requested(3)) },
    { name: 'with a pull requested it keeps it', state: st(dialing(), requested(2)), event: opened(), expected: st(open(sock, beat(0, 'requested')), requested(2)) },
    { name: 'an older dial opening late is discarded (phase kept)', state: st(dialing(0, other)), event: opened(), expected: st(dialing(0, other), idle, 5, 5, [sock]) },
    { name: 'a dial not yet created cannot open: discard', state: st(requestedDial()), event: opened(), expected: st(requestedDial(), idle, 5, 5, [sock]) },
    { name: 'open ignores its own socket again', state: st(open(sock)), event: opened(sock), expected: st(open(sock)) },
    { name: 'open discards another socket', state: st(open(other)), event: opened(), expected: st(open(other), idle, 5, 5, [sock]) },
    { name: 'backoff discards a late socket and stays in backoff', state: st(backoff()), event: opened(), expected: st(backoff(), idle, 5, 5, [sock]) },
    { name: 'hidden discards a late socket', state: st(hidden), event: opened(), expected: st(hidden, idle, 5, 5, [sock]) },
    { name: 'discards accumulate', state: st(hidden, idle, 5, 5, [other]), event: opened(), expected: st(hidden, idle, 5, 5, [other, sock]) },
  ]);
});

describe('transition: dropped', () => {
  const dropped = (socket: Sock, jitter = 0.5): Event => ({ kind: 'dropped', socket, jitter });
  run([
    { name: 'the current dial failed: back off at the same attempt', state: st(dialing(3, sock)), event: dropped(sock), expected: st(backoff(3, 2000, 'requested')) },
    { name: 'an older dial failing is ignored', state: st(dialing(3, other)), event: dropped(sock), expected: st(dialing(3, other)) },
    { name: 'requested dial ignores it', state: st(requestedDial(1)), event: dropped(sock), expected: st(requestedDial(1)) },
    { name: 'open (current socket) backs off from attempt 0', state: st(open(sock)), event: dropped(sock, 0.4), expected: st(backoff(0, 200, 'requested')) },
    { name: 'open ignores an older socket', state: st(open(sock)), event: dropped(other), expected: st(open(sock)) },
    { name: 'backoff ignores it', state: st(backoff(1)), event: dropped(sock), expected: st(backoff(1)) },
    { name: 'hidden ignores it', state: st(hidden), event: dropped(sock), expected: st(hidden) },
  ]);
});

describe('transition: retry', () => {
  const retry: Event = { kind: 'retry' };
  run([
    { name: 'backoff → a requested dial with the next attempt', state: st(backoff(2)), event: retry, expected: st(requestedDial(3)) },
    { name: 'connecting ignores it', state: st(dialing(1)), event: retry, expected: st(dialing(1)) },
    { name: 'open ignores it', state: st(open()), event: retry, expected: st(open()) },
    { name: 'hidden ignores it (no reconnect while hidden)', state: st(hidden), event: retry, expected: st(hidden) },
  ]);
});

describe('transition: signaled', () => {
  const signaled = (lastNo: number): Event => ({ kind: 'signaled', lastNo });
  run([
    { name: 'a newer lastNo raises the target and pulls', state: st(open()), event: signaled(9), expected: st(open(), requested(), 5, 9, [], restarted) },
    { name: 'one past lastSeenNo pulls', state: st(open()), event: signaled(6), expected: st(open(), requested(), 5, 6, [], restarted) },
    { name: 'during a pull it marks a follow-up', state: st(open(), inflight()), event: signaled(9), expected: st(open(), inflight(5, 'needed'), 5, 9, [], restarted) },
    { name: 'while lagging it pulls now', state: st(open(), lagging(2), 5, 7), event: signaled(9), expected: st(open(), requested(2), 5, 9, [], restarted) },
    { name: 'an already seen lastNo only restarts the tick', state: st(open()), event: signaled(5), expected: st(open(), idle, 5, 5, [], restarted) },
    { name: 'an old (reordered) lastNo keeps the higher target', state: st(open(), inflight(), 5, 9), event: signaled(7), expected: st(open(), inflight(5, 'needed'), 5, 9, [], restarted) },
    { name: 'an old lastNo below lastSeenNo does not pull', state: st(open(), idle, 5, 5), event: signaled(3), expected: st(open(), idle, 5, 5, [], restarted) },
    {
      name: 'a signal only bumps the started tick, asking for no timer',
      state: st(open(), idle, 5, 5, [], { ticker: ticking(4) }),
      event: signaled(3),
      expected: st(open(), idle, 5, 5, [], { ticker: ticking(4, 'started', true) }),
    },
    {
      name: 'a bumped tick stays bumped',
      state: st(open(), idle, 5, 5, [], { ticker: ticking(4, 'started', true) }),
      event: signaled(3),
      expected: st(open(), idle, 5, 5, [], { ticker: ticking(4, 'started', true) }),
    },
    {
      name: 'a requested tick timer is new already: nothing to bump',
      state: st(open(), idle, 5, 5, [], { ticker: ticking(4, 'requested') }),
      event: signaled(3),
      expected: st(open(), idle, 5, 5, [], { ticker: ticking(4, 'requested') }),
    },
  ]);
});

describe('transition: pulled', () => {
  const pulled = (lastNo: number | undefined, hasMore = false, jitter = 0.5): Event => ({ kind: 'pulled', lastNo, hasMore, jitter });
  run([
    { name: 'a page up to the target goes idle', state: st(open(), inflight(5), 5, 8), event: pulled(8), expected: st(open(), idle, 8, 8) },
    { name: 'a page past the target raises it', state: st(open(), inflight(5), 5, 5), event: pulled(7), expected: st(open(), idle, 7, 7) },
    { name: 'a page cut by the limit pulls again', state: st(open(), inflight(5), 5, 5), event: pulled(7, true), expected: st(open(), requested(), 7, 7) },
    { name: 'a page short of the target pulls again', state: st(open(), inflight(5), 5, 9), event: pulled(7), expected: st(open(), requested(), 7, 9) },
    { name: 'a follow-up pulls again', state: st(open(), inflight(5, 'needed'), 5, 5), event: pulled(6), expected: st(open(), requested(), 6, 6) },
    { name: 'progress resets the retry count', state: st(open(), inflight(5, 'none', 3), 5, 9), event: pulled(7), expected: st(open(), requested(0), 7, 9) },
    { name: 'an empty page at the target goes idle', state: st(open(), inflight(5), 5, 5), event: pulled(undefined), expected: st(open(), idle, 5, 5) },
    { name: 'an empty page with a follow-up pulls again', state: st(open(), inflight(5, 'needed'), 5, 5), event: pulled(undefined), expected: st(open(), requested(), 5, 5) },
    { name: 'an empty page below the target lags (lastSeenNo stays)', state: st(open(), inflight(5), 5, 9), event: pulled(undefined), expected: st(open(), lagging(1, 250, 'requested'), 5, 9) },
    { name: 'lagging backs off by retry count', state: st(open(), inflight(5, 'none', 2), 5, 9), event: pulled(undefined, false, 0.5), expected: st(open(), lagging(3, 1000, 'requested'), 5, 9) },
    { name: 'a stale page below the target lags too', state: st(open(), inflight(5), 5, 9), event: pulled(4), expected: st(open(), lagging(1, 250, 'requested'), 5, 9) },
    { name: 'a response while hidden still applies', state: st(hidden, inflight(5), 5, 5), event: pulled(6), expected: st(hidden, idle, 6, 6) },
    { name: 'idle ignores a response', state: st(open(), idle), event: pulled(9), expected: st(open(), idle) },
    { name: 'requested ignores a response', state: st(open(), requested()), event: pulled(9), expected: st(open(), requested()) },
    { name: 'lagging ignores a response', state: st(open(), lagging()), event: pulled(9), expected: st(open(), lagging()) },
  ]);
});

describe('transition: pullFailed / lagRetry', () => {
  const failed = (jitter = 0.5): Event => ({ kind: 'pullFailed', jitter });
  const lagRetry: Event = { kind: 'lagRetry' };
  run([
    { name: 'a failed pull lags with backoff', state: st(open(), inflight(5, 'none', 0)), event: failed(0.5), expected: st(open(), lagging(1, 250, 'requested')) },
    { name: 'repeated failures back off further', state: st(open(), inflight(5, 'none', 4)), event: failed(0.5), expected: st(open(), lagging(5, 4000, 'requested')) },
    { name: 'pullFailed: idle ignores it', state: st(open(), idle), event: failed(), expected: st(open(), idle) },
    { name: 'pullFailed: requested ignores it', state: st(open(), requested()), event: failed(), expected: st(open(), requested()) },
    { name: 'pullFailed: lagging ignores it', state: st(open(), lagging()), event: failed(), expected: st(open(), lagging()) },
    { name: 'lagRetry pulls again, keeping the retry count', state: st(open(), lagging(3)), event: lagRetry, expected: st(open(), requested(3)) },
    { name: 'lagRetry: idle ignores it', state: st(open(), idle), event: lagRetry, expected: st(open(), idle) },
    { name: 'lagRetry: requested ignores it', state: st(open(), requested()), event: lagRetry, expected: st(open(), requested()) },
    { name: 'lagRetry: inflight ignores it', state: st(open(), inflight()), event: lagRetry, expected: st(open(), inflight()) },
  ]);
});

describe('transition: visible / hidden / online / tick', () => {
  const visible: Event = { kind: 'visible' };
  const hide: Event = { kind: 'hidden' };
  const online: Event = { kind: 'online' };
  const tick: Event = { kind: 'tick', seq: 0 };
  const ticked = { ticker: ticking(1, 'requested') };
  run([
    { name: 'visible: hidden requests a dial from attempt 0 and pulls', state: st(hidden, idle), event: visible, expected: st(requestedDial(0), requested()) },
    { name: 'visible: hidden with a pull in flight marks a follow-up', state: st(hidden, inflight()), event: visible, expected: st(requestedDial(0), inflight(5, 'needed')) },
    { name: 'visible: already visible changes nothing', state: st(open(), idle), event: visible, expected: st(open(), idle) },
    { name: 'hidden: open closes its socket', state: st(open(sock)), event: hide, expected: st(hidden, idle, 5, 5, [sock]) },
    { name: 'hidden: a pending dial is closed', state: st(dialing(2, sock)), event: hide, expected: st(hidden, idle, 5, 5, [sock]) },
    { name: 'hidden: a requested dial is dropped', state: st(requestedDial(2)), event: hide, expected: st(hidden) },
    { name: 'hidden: backoff stops', state: st(backoff(2)), event: hide, expected: st(hidden) },
    { name: 'hidden: hidden stays', state: st(hidden), event: hide, expected: st(hidden) },
    { name: 'hidden: a lagging retry stops', state: st(open(), lagging()), event: hide, expected: st(hidden, idle, 5, 5, [sock]) },
    { name: 'hidden: an in-flight pull continues', state: st(open(), inflight()), event: hide, expected: st(hidden, inflight(), 5, 5, [sock]) },
    { name: 'online: backoff dials now and pulls', state: st(backoff(4)), event: online, expected: st(requestedDial(0), requested()) },
    { name: 'online: open pulls', state: st(open()), event: online, expected: st(open(), requested()) },
    { name: 'online: connecting pulls', state: st(dialing(1)), event: online, expected: st(dialing(1), requested()) },
    { name: 'online: hidden stays put', state: st(hidden), event: online, expected: st(hidden) },
    { name: 'tick: open pulls and asks for the next tick', state: st(open()), event: tick, expected: st(open(), requested(), 5, 5, [], ticked) },
    { name: 'tick: during a pull marks a follow-up', state: st(open(), inflight()), event: tick, expected: st(open(), inflight(5, 'needed'), 5, 5, [], ticked) },
    { name: 'tick: backoff still pulls over HTTP', state: st(backoff()), event: tick, expected: st(backoff(), requested(), 5, 5, [], ticked) },
    { name: 'tick: hidden only asks for the next tick', state: st(hidden), event: tick, expected: st(hidden, idle, 5, 5, [], ticked) },
    { name: 'tick: a bumped tick re-arms without pulling', state: st(open(), idle, 5, 5, [], { ticker: ticking(0, 'started', true) }), event: tick, expected: st(open(), idle, 5, 5, [], ticked) },
    {
      name: 'tick: a stale bumped tick is ignored',
      state: st(open(), idle, 5, 5, [], { ticker: ticking(1, 'started', true) }),
      event: tick,
      expected: st(open(), idle, 5, 5, [], { ticker: ticking(1, 'started', true) }),
    },
    { name: 'tick: a stale tick (restarted since) is ignored', state: st(open(), idle, 5, 5, [], { ticker: ticking(1) }), event: tick, expected: st(open(), idle, 5, 5, [], { ticker: ticking(1) }) },
  ]);
});

describe('transition: issued (the driver took the effects)', () => {
  const issued: Event = { kind: 'issued' };
  run([
    { name: 'a requested dial waits for `dialed`', state: st(requestedDial(1)), event: issued, expected: st(requestedDial(1)) },
    { name: 'a requested retry timer starts', state: st(backoff(1, 300, 'requested')), event: issued, expected: st(backoff(1, 300, 'started')) },
    { name: 'the discard list empties', state: st(hidden, idle, 5, 5, [sock, other]), event: issued, expected: st(hidden) },
    { name: 'open stays', state: st(open()), event: issued, expected: st(open()) },
    { name: 'dialing stays', state: st(dialing()), event: issued, expected: st(dialing()) },
    { name: 'a requested pull goes in flight after lastSeenNo', state: st(open(), requested(2), 7, 9), event: issued, expected: st(open(), inflight(7, 'none', 2), 7, 9) },
    { name: 'a requested lag timer starts', state: st(open(), lagging(2, 50, 'requested')), event: issued, expected: st(open(), lagging(2, 50, 'started')) },
    { name: 'idle stays', state: st(open(), idle), event: issued, expected: st(open(), idle) },
    { name: 'inflight stays', state: st(open(), inflight(3, 'needed')), event: issued, expected: st(open(), inflight(3, 'needed')) },
    { name: 'a requested heartbeat timer starts', state: st(open(sock, beat(2, 'requested', 'pinging'))), event: issued, expected: st(open(sock, beat(2, 'started', 'pinging'))) },
    { name: 'a requested tick starts', state: st(open(), idle, 5, 5, [], { ticker: ticking(3, 'requested') }), event: issued, expected: st(open(), idle, 5, 5, [], { ticker: ticking(3) }) },
    { name: 'applied frames are emptied', state: st(open(), idle, 5, 5, [], { frames: ['a', 'b'] }), event: issued, expected: st(open()) },
    {
      name: 'requested re-reads go in flight and waiting timers start',
      state: st(open(), idle, 5, 5, [], {
        rereads: [
          { no: 2, retries: 0, step: { kind: 'requested' } },
          { no: 3, retries: 1, step: { kind: 'waiting', delayMs: 50, timer: 'requested' } },
          { no: 4, retries: 0, step: { kind: 'inflight' } },
        ],
      }),
      event: issued,
      expected: st(open(), idle, 5, 5, [], {
        rereads: [
          { no: 2, retries: 0, step: { kind: 'inflight' } },
          { no: 3, retries: 1, step: { kind: 'waiting', delayMs: 50, timer: 'started' } },
          { no: 4, retries: 0, step: { kind: 'inflight' } },
        ],
      }),
    },
    {
      name: 'a requested teardown starts',
      state: st(open(), idle, 5, 5, [], { life: { kind: 'terminating', timer: 'requested' } }),
      event: issued,
      expected: st(open(), idle, 5, 5, [], { life: { kind: 'terminating', timer: 'started' } }),
    },
  ]);
});

describe('fx', () => {
  it.each<{ name: string; state: State; expected: readonly Effect[] }>([
    { name: 'a requested dial connects', state: st(requestedDial()), expected: [{ kind: 'connect' }] },
    { name: 'dialing does nothing', state: st(dialing()), expected: [] },
    { name: 'open does nothing', state: st(open()), expected: [] },
    { name: 'backoff (requested) schedules the retry', state: st(backoff(2, 1234, 'requested')), expected: [{ kind: 'scheduleRetry', delayMs: 1234 }] },
    { name: 'backoff (started) does nothing', state: st(backoff(2, 1234, 'started')), expected: [] },
    { name: 'hidden does nothing', state: st(hidden), expected: [] },
    {
      name: 'discarded sockets are closed',
      state: st(hidden, idle, 5, 5, [sock, other]),
      expected: [
        { kind: 'closeSocket', socket: sock },
        { kind: 'closeSocket', socket: other },
      ],
    },
    { name: 'a requested pull pulls after lastSeenNo', state: st(open(), requested(), 7, 9), expected: [{ kind: 'pull', afterNo: 7 }] },
    { name: 'inflight does nothing', state: st(open(), inflight()), expected: [] },
    { name: 'lagging (requested) schedules the pull retry', state: st(open(), lagging(1, 321, 'requested')), expected: [{ kind: 'schedulePullRetry', delayMs: 321 }] },
    { name: 'lagging (started) does nothing', state: st(open(), lagging(1, 321, 'started')), expected: [] },
    {
      name: 'closes first, then connects, then pulls',
      state: st(requestedDial(), requested(), 3, 3, [other]),
      expected: [{ kind: 'closeSocket', socket: other }, { kind: 'connect' }, { kind: 'pull', afterNo: 3 }],
    },
  ])('$name', ({ state, expected }) => {
    expect(fx(state)).toEqual(expected);
  });
});

describe('transition: frame / heartbeatDue (the heartbeat of the open socket)', () => {
  const frame = (socket: Sock = sock): Event => ({ kind: 'frame', socket });
  const due = (seq: number, socket: Sock = sock, jitter = 0.5): Event => ({ kind: 'heartbeatDue', socket, seq, jitter });
  run([
    { name: 'a frame proves the socket alive: quiet again with a new timer', state: st(open(sock, beat(3, 'started', 'pinging'))), event: frame(), expected: st(open(sock, beat(4, 'requested'))) },
    { name: 'a frame while quiet only marks it framed (no new timer)', state: st(open(sock, beat(3))), event: frame(), expected: st(open(sock, beat(3, 'started', 'quiet', true))) },
    { name: 'a frame while framed stays framed', state: st(open(sock, beat(3, 'started', 'quiet', true))), event: frame(), expected: st(open(sock, beat(3, 'started', 'quiet', true))) },
    { name: 'a frame before the quiet timer started changes nothing', state: st(open(sock, beat(3, 'requested'))), event: frame(), expected: st(open(sock, beat(3, 'requested'))) },
    { name: 'a framed quiet timer re-arms instead of pinging', state: st(open(sock, beat(3, 'started', 'quiet', true))), event: due(3), expected: st(open(sock, beat(4, 'requested'))) },
    {
      name: 'a stale timer of a framed quiet heartbeat is ignored',
      state: st(open(sock, beat(3, 'started', 'quiet', true))),
      event: due(2),
      expected: st(open(sock, beat(3, 'started', 'quiet', true))),
    },
    { name: 'a frame from another socket changes nothing', state: st(open(sock, beat(3))), event: frame(other), expected: st(open(sock, beat(3))) },
    { name: 'a frame while connecting changes nothing', state: st(dialing(0, sock)), event: frame(), expected: st(dialing(0, sock)) },
    { name: 'a frame in backoff changes nothing', state: st(backoff()), event: frame(), expected: st(backoff()) },
    { name: 'the quiet timer pings', state: st(open(sock, beat(3))), event: due(3), expected: st(open(sock, beat(4, 'requested', 'pinging'))) },
    {
      name: 'the ping timer drops a socket that did not answer',
      state: st(open(sock, beat(4, 'started', 'pinging'))),
      event: due(4, sock, 0.4),
      expected: st(backoff(0, 200, 'requested'), idle, 5, 5, [sock]),
    },
    { name: 'a stale timer (a frame came since) is ignored', state: st(open(sock, beat(5, 'started', 'pinging'))), event: due(4), expected: st(open(sock, beat(5, 'started', 'pinging'))) },
    { name: 'a newer seq than the current one is ignored too', state: st(open(sock, beat(3))), event: due(4), expected: st(open(sock, beat(3))) },
    { name: 'a timer of an older socket with the same seq is ignored', state: st(open(sock, beat(0))), event: due(0, other), expected: st(open(sock, beat(0))) },
    { name: 'a timer after the socket closed is ignored', state: st(backoff()), event: due(0), expected: st(backoff()) },
    { name: 'a timer while hidden is ignored', state: st(hidden), event: due(0), expected: st(hidden) },
  ]);
});

describe('transition: framed (board frames, re-applied after the refetch that ran while they came)', () => {
  const framed = (frame: Frame): Event => ({ kind: 'framed', frame });
  const pulled: Event = { kind: 'pulled', hasMore: false, jitter: 0 };
  run([
    { name: 'a frame is applied and restarts the tick', state: st(open()), event: framed('a'), expected: st(open(), idle, 5, 5, [], { ...restarted, frames: ['a'] }) },
    { name: 'frames queue until issued', state: st(open(), idle, 5, 5, [], { frames: ['a'] }), event: framed('b'), expected: st(open(), idle, 5, 5, [], { ...restarted, frames: ['a', 'b'] }) },
    {
      name: 'during a refetch it is also kept for after it',
      state: st(open(), inflight(5, 'none', 0, ['a'])),
      event: framed('b'),
      expected: st(open(), inflight(5, 'none', 0, ['a', 'b']), 5, 5, [], { ...restarted, frames: ['b'] }),
    },
    { name: 'a requested refetch has not read yet: no copy', state: st(open(), requested()), event: framed('b'), expected: st(open(), requested(), 5, 5, [], { ...restarted, frames: ['b'] }) },
    { name: 'the refetch is done: its frames go on again', state: st(open(), inflight(5, 'none', 0, ['a', 'b']), 5, 5), event: pulled, expected: st(open(), idle, 5, 5, [], { frames: ['a', 'b'] }) },
    {
      name: 'a failed refetch changed nothing: its frames are dropped',
      state: st(open(), inflight(5, 'none', 0, ['a'])),
      event: { kind: 'pullFailed', jitter: 0.5 },
      expected: st(open(), lagging(1, 250, 'requested')),
    },
  ]);
});

describe('transition: postDeleted / reread / rereadFailed / rereadRetry', () => {
  const deleted = (no: number): Event => ({ kind: 'postDeleted', no });
  const entry = (no: number, step: Reread['step'], retries = 0): Reread => ({ no, retries, step });
  const reqd: Reread['step'] = { kind: 'requested' };
  const flying: Reread['step'] = { kind: 'inflight' };
  const waiting = (delayMs: number, timer: 'requested' | 'started' = 'started'): Reread['step'] => ({ kind: 'waiting', delayMs, timer });
  const with_ = (rereads: readonly Reread[], extra: Extra = {}): State => st(open(), idle, 5, 5, [], { ...extra, rereads });
  run([
    { name: 'a deletion asks to re-read the post and restarts the tick', state: with_([]), event: deleted(2), expected: with_([entry(2, reqd)], restarted) },
    { name: 'deletions queue', state: with_([entry(2, flying)]), event: deleted(3), expected: with_([entry(2, flying), entry(3, reqd)], restarted) },
    { name: 'a repeated deletion of a post being re-read changes nothing else', state: with_([entry(2, flying)]), event: deleted(2), expected: with_([entry(2, flying)], restarted) },
    { name: 'a re-read done drops its entry', state: with_([entry(2, flying), entry(3, reqd)]), event: { kind: 'reread', no: 2 }, expected: with_([entry(3, reqd)]) },
    { name: 'reread: a requested entry has not been sent', state: with_([entry(2, reqd)]), event: { kind: 'reread', no: 2 }, expected: with_([entry(2, reqd)]) },
    { name: 'reread: an unknown no', state: with_([entry(2, flying)]), event: { kind: 'reread', no: 9 }, expected: with_([entry(2, flying)]) },
    {
      name: 'a failed re-read waits with backoff, then retries',
      state: with_([entry(3, reqd), entry(2, flying, 2)]),
      event: { kind: 'rereadFailed', no: 2, jitter: 0.5 },
      expected: with_([entry(3, reqd), entry(2, waiting(1000, 'requested'), 3)]),
    },
    { name: 'rereadFailed: only an inflight entry', state: with_([entry(2, waiting(5))]), event: { kind: 'rereadFailed', no: 2, jitter: 0.5 }, expected: with_([entry(2, waiting(5))]) },
    { name: 'rereadFailed: an unknown no', state: with_([]), event: { kind: 'rereadFailed', no: 2, jitter: 0.5 }, expected: with_([]) },
    {
      name: 'the retry timer asks again, keeping the count',
      state: with_([entry(2, waiting(5), 3), entry(4, flying)]),
      event: { kind: 'rereadRetry', no: 2 },
      expected: with_([entry(2, reqd, 3), entry(4, flying)]),
    },
    { name: 'rereadRetry: only a waiting entry', state: with_([entry(2, flying)]), event: { kind: 'rereadRetry', no: 2 }, expected: with_([entry(2, flying)]) },
    {
      name: 'a failure after many retries still waits, the delay capped at RECONNECT_CAP_MS',
      state: with_([entry(3, reqd), entry(2, flying, 7)]),
      event: { kind: 'rereadFailed', no: 2, jitter: 0.5 },
      expected: with_([entry(3, reqd), entry(2, waiting(RECONNECT_CAP_MS / 2, 'requested'), 8)]),
    },
    { name: 'a 404 (post or thread gone) gives the re-read up', state: with_([entry(2, flying, 1), entry(3, reqd)]), event: { kind: 'rereadGone', no: 2 }, expected: with_([entry(3, reqd)]) },
    { name: 'rereadGone: a requested entry has not been sent', state: with_([entry(2, reqd)]), event: { kind: 'rereadGone', no: 2 }, expected: with_([entry(2, reqd)]) },
    { name: 'rereadGone: a waiting entry', state: with_([entry(2, waiting(5))]), event: { kind: 'rereadGone', no: 2 }, expected: with_([entry(2, waiting(5))]) },
    { name: 'rereadGone: an unknown no', state: with_([entry(2, flying)]), event: { kind: 'rereadGone', no: 9 }, expected: with_([entry(2, flying)]) },
  ]);

  it('keeps retrying a re-read through a long outage, so the deletion is shown once it ends', () => {
    const failOnce = (state: State): State => {
      const failed = transition(state, { kind: 'rereadFailed', no: 2, jitter: 0.99 });
      return transition(transition(failed, { kind: 'rereadRetry', no: 2 }), { kind: 'issued' });
    };
    const outage = Array.from({ length: 20 }).reduce<State>((state) => failOnce(state), with_([entry(2, flying)]));

    expect(outage.rereads).toEqual([entry(2, flying, 20)]);
    expect(transition(outage, { kind: 'reread', no: 2 }).rereads).toEqual([]);
  });
});

describe('transition: terminateRequested / terminateCancelled / teardownDue (StrictMode)', () => {
  const life = (value: Life, phase: StreamPhase<Sock> = open()): State => st(phase, idle, 5, 5, [], { life: value });
  const terminating = (timer: 'requested' | 'started' = 'started'): Life => ({ kind: 'terminating', timer });
  const terminated = (release: 'requested' | 'started' = 'started'): Life => ({ kind: 'terminated', release });
  run([
    { name: 'terminate schedules the teardown', state: life(running), event: { kind: 'terminateRequested' }, expected: life(terminating('requested')) },
    { name: 'terminate twice keeps the first', state: life(terminating()), event: { kind: 'terminateRequested' }, expected: life(terminating()) },
    { name: 'cancel (the remount) keeps the socket', state: life(terminating()), event: { kind: 'terminateCancelled', visibility: 'visible' }, expected: life(running) },
    { name: 'cancel while running changes nothing', state: life(running), event: { kind: 'terminateCancelled', visibility: 'visible' }, expected: life(running) },
    { name: 'the teardown releases everything', state: life(terminating()), event: { kind: 'teardownDue' }, expected: life(terminated('requested')) },
    { name: 'a teardown after the remount is ignored', state: life(running), event: { kind: 'teardownDue' }, expected: life(running) },
    {
      name: 'terminating still runs the stream',
      state: life(terminating()),
      event: { kind: 'signaled', lastNo: 9 },
      expected: st(open(), requested(), 5, 9, [], { ...restarted, life: terminating() }),
    },
    { name: 'issued marks the release taken', state: life(terminated('requested')), event: { kind: 'issued' }, expected: life(terminated()) },
    {
      name: 'a remount after the teardown starts over from what was seen',
      state: st(backoff(), inflight(), 7, 9, [], { life: terminated(), ticker: ticking(4), rereads: [{ no: 2, retries: 0, step: { kind: 'inflight' } }] }),
      event: { kind: 'terminateCancelled', visibility: 'visible' },
      expected: st(requestedDial(0), idle, 7, 9, [], { ticker: ticking(5, 'requested') }),
    },
    {
      name: 'a remount after the teardown in a background tab starts over hidden (no dial)',
      state: st(backoff(), inflight(), 7, 9, [], { life: terminated(), ticker: ticking(4) }),
      event: { kind: 'terminateCancelled', visibility: 'hidden' },
      expected: st(hidden, idle, 7, 9, [], { ticker: ticking(5, 'requested') }),
    },
    {
      name: 'cancel in a background tab keeps the phase (hidden came first)',
      state: life(terminating(), hidden),
      event: { kind: 'terminateCancelled', visibility: 'hidden' },
      expected: life(running, hidden),
    },
  ]);

  it.each<{ name: string; state: State; event: Event }>([
    { name: 'terminate while terminating', state: life(terminating()), event: { kind: 'terminateRequested' } },
    { name: 'cancel while running', state: life(running), event: { kind: 'terminateCancelled', visibility: 'visible' } },
    { name: 'teardown while running', state: life(running), event: { kind: 'teardownDue' } },
  ])('returns the same state', ({ state, event }) => {
    expect(transition(state, event)).toBe(state);
  });

  const all: readonly Event[] = [
    { kind: 'dialed', socket: sock },
    { kind: 'opened', socket: sock },
    { kind: 'dropped', socket: sock, jitter: 0 },
    { kind: 'retry' },
    { kind: 'signaled', lastNo: 9 },
    { kind: 'pulled', lastNo: 9, hasMore: false, jitter: 0 },
    { kind: 'pullFailed', jitter: 0 },
    { kind: 'lagRetry' },
    { kind: 'visible' },
    { kind: 'hidden' },
    { kind: 'online' },
    { kind: 'tick', seq: 0 },
    { kind: 'frame', socket: sock },
    { kind: 'heartbeatDue', socket: sock, seq: 0, jitter: 0 },
    { kind: 'framed', frame: 'a' },
    { kind: 'postDeleted', no: 2 },
    { kind: 'reread', no: 2 },
    { kind: 'rereadGone', no: 2 },
    { kind: 'rereadFailed', no: 2, jitter: 0 },
    { kind: 'rereadRetry', no: 2 },
    { kind: 'terminateRequested' },
    { kind: 'teardownDue' },
    { kind: 'issued' },
  ];
  it.each(all)('terminated ignores $kind', (event) => {
    const state = st(open(), inflight(), 5, 5, [], { life: terminated(), rereads: [{ no: 2, retries: 0, step: { kind: 'inflight' } }] });
    expect(transition(state, event)).toBe(state);
  });
});

describe('fx: timers, frames, re-reads and the lifecycle', () => {
  it.each<{ name: string; state: State; expected: readonly Effect[] }>([
    { name: 'a quiet heartbeat waits HEARTBEAT_IDLE_MS', state: st(open(sock, beat(3, 'requested'))), expected: [{ kind: 'scheduleHeartbeat', socket: sock, seq: 3, delayMs: HEARTBEAT_IDLE_MS }] },
    {
      name: 'a ping is sent, then the timeout is scheduled',
      state: st(open(sock, beat(4, 'requested', 'pinging'))),
      expected: [
        { kind: 'sendPing', socket: sock },
        { kind: 'scheduleHeartbeat', socket: sock, seq: 4, delayMs: HEARTBEAT_TIMEOUT_MS },
      ],
    },
    { name: 'a started heartbeat does nothing', state: st(open(sock, beat(4, 'started', 'pinging'))), expected: [] },
    { name: 'a requested tick is scheduled', state: st(hidden, idle, 5, 5, [], { ticker: ticking(2, 'requested') }), expected: [{ kind: 'scheduleTick', seq: 2, delayMs: PERIODIC_PULL_MS }] },
    {
      name: 'frames are applied in order',
      state: st(hidden, idle, 5, 5, [], { frames: ['a', 'b'] }),
      expected: [
        { kind: 'applyFrame', frame: 'a' },
        { kind: 'applyFrame', frame: 'b' },
      ],
    },
    {
      name: 'requested re-reads are sent and waiting ones scheduled',
      state: st(hidden, idle, 5, 5, [], {
        rereads: [
          { no: 2, retries: 0, step: { kind: 'requested' } },
          { no: 3, retries: 1, step: { kind: 'waiting', delayMs: 70, timer: 'requested' } },
          { no: 4, retries: 1, step: { kind: 'waiting', delayMs: 70, timer: 'started' } },
          { no: 5, retries: 0, step: { kind: 'inflight' } },
        ],
      }),
      expected: [
        { kind: 'rereadPost', no: 2 },
        { kind: 'scheduleRereadRetry', no: 3, delayMs: 70 },
      ],
    },
    { name: 'a requested teardown is scheduled', state: st(hidden, idle, 5, 5, [], { life: { kind: 'terminating', timer: 'requested' } }), expected: [{ kind: 'scheduleTeardown' }] },
    { name: 'a started teardown does nothing', state: st(hidden, idle, 5, 5, [], { life: { kind: 'terminating', timer: 'started' } }), expected: [] },
    {
      name: 'terminated only releases, whatever else is requested',
      state: st(requestedDial(), requested(), 5, 5, [sock], { life: { kind: 'terminated', release: 'requested' }, frames: ['a'], ticker: ticking(0, 'requested') }),
      expected: [{ kind: 'release' }],
    },
    { name: 'terminated after the release does nothing', state: st(requestedDial(), requested(), 5, 5, [sock], { life: { kind: 'terminated', release: 'started' } }), expected: [] },
    {
      name: 'order: close, connection, tick, frames, pull, re-reads, teardown',
      state: st(requestedDial(), requested(), 3, 3, [other], {
        ticker: ticking(1, 'requested'),
        frames: ['a'],
        rereads: [{ no: 2, retries: 0, step: { kind: 'requested' } }],
        life: { kind: 'terminating', timer: 'requested' },
      }),
      expected: [
        { kind: 'closeSocket', socket: other },
        { kind: 'connect' },
        { kind: 'scheduleTick', seq: 1, delayMs: PERIODIC_PULL_MS },
        { kind: 'applyFrame', frame: 'a' },
        { kind: 'pull', afterNo: 3 },
        { kind: 'rereadPost', no: 2 },
        { kind: 'scheduleTeardown' },
      ],
    },
  ])('$name', ({ state, expected }) => {
    expect(fx(state)).toEqual(expected);
  });
});

describe('driver loop', () => {
  type Step = { readonly state: State; readonly effects: readonly Effect[] };
  const dispatch = (state: State, event: Event): Step => {
    const after = transition(state, event);
    return { state: transition(after, { kind: 'issued' }), effects: fx(after) };
  };

  it('signals during a pull do not start a second pull (single flight)', () => {
    const a = dispatch(st(open()), { kind: 'signaled', lastNo: 6 });
    const b = dispatch(a.state, { kind: 'signaled', lastNo: 7 });
    const c = dispatch(b.state, { kind: 'pulled', lastNo: 6, hasMore: false, jitter: 0 });
    const d = dispatch(c.state, { kind: 'pulled', lastNo: 7, hasMore: false, jitter: 0 });
    expect([a.effects, b.effects, c.effects, d.effects]).toEqual([[{ kind: 'pull', afterNo: 5 }], [], [{ kind: 'pull', afterNo: 6 }], []]);
    expect(d.state).toEqual(st(open(), idle, 7, 7, [], { ticker: ticking(0, 'started', true) }));
  });

  it('a burst of frames asks for no timer; the bumped tick and framed heartbeat each re-arm once', () => {
    const burst = Array.from({ length: 1000 }, (_v, i): Event => (i % 2 === 0 ? { kind: 'frame', socket: sock } : { kind: 'framed', frame: 'x' }));
    const after = burst.reduce<Step>(
      (step, event) => ({ state: dispatch(step.state, event).state, effects: [...step.effects, ...dispatch(step.state, event).effects.filter((e) => e.kind !== 'applyFrame')] }),
      { state: st(open()), effects: [] },
    );
    expect(after.effects).toEqual([]);
    const beatDue = dispatch(after.state, { kind: 'heartbeatDue', socket: sock, seq: 0, jitter: 0 });
    const tickDue = dispatch(beatDue.state, { kind: 'tick', seq: 0 });
    expect([beatDue.effects, tickDue.effects]).toEqual([
      [{ kind: 'scheduleHeartbeat', socket: sock, seq: 1, delayMs: HEARTBEAT_IDLE_MS }],
      [{ kind: 'scheduleTick', seq: 1, delayMs: PERIODIC_PULL_MS }],
    ]);
  });

  // Regression (found by the review, now `bugLateOpenHides` in specs/realtime-catchup.qnt): a dial that
  // outlived hide → show used to move a visible tab to `hidden` for good.
  it('a dial that outlives hide/show never strands a visible tab', () => {
    const dial1 = { id: 1 };
    const dial2 = { id: 2 };
    const mounted = dispatch(initialStream<Sock, Frame>(0), { kind: 'issued' });
    expect(mounted.effects).toEqual([{ kind: 'connect' }]);
    const s1 = dispatch(mounted.state, { kind: 'dialed', socket: dial1 });
    const s2 = dispatch(s1.state, { kind: 'hidden' });
    expect(s2.effects).toEqual([{ kind: 'closeSocket', socket: dial1 }]);
    const s3 = dispatch(s2.state, { kind: 'visible' });
    const s4 = dispatch(s3.state, { kind: 'dialed', socket: dial2 });
    const s5 = dispatch(s4.state, { kind: 'dropped', socket: dial1, jitter: 0 });
    const s6 = dispatch(s5.state, { kind: 'opened', socket: dial2 });
    expect(s6.state.phase).toEqual(open(dial2, beat(0)));
    const late = dispatch(s6.state, { kind: 'opened', socket: dial1 });
    expect(late.effects).toEqual([{ kind: 'closeSocket', socket: dial1 }]);
    expect(late.state.phase).toEqual(open(dial2, beat(0)));
  });
});
