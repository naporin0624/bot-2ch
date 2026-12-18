import { describe, expect, it } from 'vitest';
import { PERIODIC_PULL_MS, RECONNECT_BASE_MS, RECONNECT_CAP_MS, backoffDelay, fx, initialStream, isVisible, transition } from './thread-stream';
import type { StreamEffect, StreamEvent, StreamPhase, StreamPull, StreamState } from './thread-stream';

type Sock = { readonly id: number };
const sock: Sock = { id: 1 };
const other: Sock = { id: 2 };

const requestedDial = (attempt = 0): StreamPhase<Sock> => ({ kind: 'connecting', attempt, dial: { kind: 'requested' } });
const dialing = (attempt = 0, socket: Sock = sock): StreamPhase<Sock> => ({ kind: 'connecting', attempt, dial: { kind: 'dialing', socket } });
const open = (socket: Sock = sock): StreamPhase<Sock> => ({ kind: 'open', socket });
const backoff = (attempt = 0, delayMs = 100, timer: 'requested' | 'started' = 'started'): StreamPhase<Sock> => ({ kind: 'backoff', attempt, delayMs, timer });
const hidden: StreamPhase<Sock> = { kind: 'hidden' };

const idle: StreamPull = { kind: 'idle' };
const requested = (retries = 0): StreamPull => ({ kind: 'requested', retries });
const inflight = (afterNo = 5, followUp: 'none' | 'needed' = 'none', retries = 0): StreamPull => ({ kind: 'inflight', afterNo, followUp, retries });
const lagging = (retries = 1, delayMs = 100, timer: 'requested' | 'started' = 'started'): StreamPull => ({ kind: 'lagging', retries, delayMs, timer });

const st = (phase: StreamPhase<Sock>, pull: StreamPull = idle, lastSeenNo = 5, targetNo = 5, discard: readonly Sock[] = []): StreamState<Sock> => ({ phase, lastSeenNo, targetNo, pull, discard });

type Row = { readonly name: string; readonly state: StreamState<Sock>; readonly event: StreamEvent<Sock>; readonly expected: StreamState<Sock> };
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
    expect([RECONNECT_BASE_MS, RECONNECT_CAP_MS, PERIODIC_PULL_MS]).toEqual([500, 30_000, 45_000]);
  });
});

describe('initialStream', () => {
  it('requests a dial from the SSR loader’s last no', () => {
    expect(initialStream<Sock>(12)).toEqual({ phase: requestedDial(0), lastSeenNo: 12, targetNo: 12, pull: idle, discard: [] });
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
  const dialed: StreamEvent<Sock> = { kind: 'dialed', socket: sock };
  run([
    { name: 'a requested dial now holds its socket', state: st(requestedDial(2)), event: dialed, expected: st(dialing(2, sock)) },
    { name: 'a second socket while dialing is discarded', state: st(dialing(0, other)), event: dialed, expected: st(dialing(0, other), idle, 5, 5, [sock]) },
    { name: 'open discards it', state: st(open(other)), event: dialed, expected: st(open(other), idle, 5, 5, [sock]) },
    { name: 'backoff discards it', state: st(backoff()), event: dialed, expected: st(backoff(), idle, 5, 5, [sock]) },
    { name: 'hidden discards it', state: st(hidden), event: dialed, expected: st(hidden, idle, 5, 5, [sock]) },
  ]);
});

describe('transition: opened', () => {
  const opened = (socket: Sock = sock): StreamEvent<Sock> => ({ kind: 'opened', socket });
  run([
    { name: 'the current dial opens, then pulls (subscribe first)', state: st(dialing(2)), event: opened(), expected: st(open(), requested()) },
    { name: 'with a pull in flight it marks a follow-up', state: st(dialing(), inflight()), event: opened(), expected: st(open(), inflight(5, 'needed')) },
    { name: 'while lagging it pulls now and keeps the retry count', state: st(dialing(), lagging(3)), event: opened(), expected: st(open(), requested(3)) },
    { name: 'with a pull requested it keeps it', state: st(dialing(), requested(2)), event: opened(), expected: st(open(), requested(2)) },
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
  const dropped = (socket: Sock, jitter = 0.5): StreamEvent<Sock> => ({ kind: 'dropped', socket, jitter });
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
  const retry: StreamEvent<Sock> = { kind: 'retry' };
  run([
    { name: 'backoff → a requested dial with the next attempt', state: st(backoff(2)), event: retry, expected: st(requestedDial(3)) },
    { name: 'connecting ignores it', state: st(dialing(1)), event: retry, expected: st(dialing(1)) },
    { name: 'open ignores it', state: st(open()), event: retry, expected: st(open()) },
    { name: 'hidden ignores it (no reconnect while hidden)', state: st(hidden), event: retry, expected: st(hidden) },
  ]);
});

describe('transition: signaled', () => {
  const signaled = (lastNo: number): StreamEvent<Sock> => ({ kind: 'signaled', lastNo });
  run([
    { name: 'a newer lastNo raises the target and pulls', state: st(open()), event: signaled(9), expected: st(open(), requested(), 5, 9) },
    { name: 'one past lastSeenNo pulls', state: st(open()), event: signaled(6), expected: st(open(), requested(), 5, 6) },
    { name: 'during a pull it marks a follow-up', state: st(open(), inflight()), event: signaled(9), expected: st(open(), inflight(5, 'needed'), 5, 9) },
    { name: 'while lagging it pulls now', state: st(open(), lagging(2), 5, 7), event: signaled(9), expected: st(open(), requested(2), 5, 9) },
    { name: 'an already seen lastNo changes nothing', state: st(open()), event: signaled(5), expected: st(open()) },
    { name: 'an old (reordered) lastNo keeps the higher target', state: st(open(), inflight(), 5, 9), event: signaled(7), expected: st(open(), inflight(5, 'needed'), 5, 9) },
    { name: 'an old lastNo below lastSeenNo does not pull', state: st(open(), idle, 5, 5), event: signaled(3), expected: st(open(), idle, 5, 5) },
  ]);
});

describe('transition: pulled', () => {
  const pulled = (lastNo: number | undefined, hasMore = false, jitter = 0.5): StreamEvent<Sock> => ({ kind: 'pulled', lastNo, hasMore, jitter });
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
  const failed = (jitter = 0.5): StreamEvent<Sock> => ({ kind: 'pullFailed', jitter });
  const lagRetry: StreamEvent<Sock> = { kind: 'lagRetry' };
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
  const visible: StreamEvent<Sock> = { kind: 'visible' };
  const hide: StreamEvent<Sock> = { kind: 'hidden' };
  const online: StreamEvent<Sock> = { kind: 'online' };
  const tick: StreamEvent<Sock> = { kind: 'tick' };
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
    { name: 'tick: open pulls', state: st(open()), event: tick, expected: st(open(), requested()) },
    { name: 'tick: during a pull marks a follow-up', state: st(open(), inflight()), event: tick, expected: st(open(), inflight(5, 'needed')) },
    { name: 'tick: backoff still pulls over HTTP', state: st(backoff()), event: tick, expected: st(backoff(), requested()) },
    { name: 'tick: hidden does nothing', state: st(hidden), event: tick, expected: st(hidden) },
  ]);
});

describe('transition: issued (the driver took the effects)', () => {
  const issued: StreamEvent<Sock> = { kind: 'issued' };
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
  ]);
});

describe('fx', () => {
  it.each<{ name: string; state: StreamState<Sock>; expected: readonly StreamEffect<Sock>[] }>([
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

describe('driver loop', () => {
  type Step = { readonly state: StreamState<Sock>; readonly effects: readonly StreamEffect<Sock>[] };
  const dispatch = (state: StreamState<Sock>, event: StreamEvent<Sock>): Step => {
    const next = transition(state, event);
    return { state: transition(next, { kind: 'issued' }), effects: fx(next) };
  };

  it('signals during a pull do not start a second pull (single flight)', () => {
    const a = dispatch(st(open()), { kind: 'signaled', lastNo: 6 });
    const b = dispatch(a.state, { kind: 'signaled', lastNo: 7 });
    const c = dispatch(b.state, { kind: 'pulled', lastNo: 6, hasMore: false, jitter: 0 });
    const d = dispatch(c.state, { kind: 'pulled', lastNo: 7, hasMore: false, jitter: 0 });
    expect([a.effects, b.effects, c.effects, d.effects]).toEqual([[{ kind: 'pull', afterNo: 5 }], [], [{ kind: 'pull', afterNo: 6 }], []]);
    expect(d.state).toEqual(st(open(), idle, 7, 7));
  });

  // Regression (found by the review, now `bugLateOpenHides` in specs/realtime-catchup.qnt): a dial that
  // outlived hide → show used to move a visible tab to `hidden` for good.
  it('a dial that outlives hide/show never strands a visible tab', () => {
    const dial1 = { id: 1 };
    const dial2 = { id: 2 };
    const mounted = dispatch(initialStream<Sock>(0), { kind: 'issued' });
    expect(mounted.effects).toEqual([{ kind: 'connect' }]);
    const s1 = dispatch(mounted.state, { kind: 'dialed', socket: dial1 });
    const s2 = dispatch(s1.state, { kind: 'hidden' });
    expect(s2.effects).toEqual([{ kind: 'closeSocket', socket: dial1 }]);
    const s3 = dispatch(s2.state, { kind: 'visible' });
    const s4 = dispatch(s3.state, { kind: 'dialed', socket: dial2 });
    const s5 = dispatch(s4.state, { kind: 'dropped', socket: dial1, jitter: 0 });
    const s6 = dispatch(s5.state, { kind: 'opened', socket: dial2 });
    expect(s6.state.phase).toEqual({ kind: 'open', socket: dial2 });
    const late = dispatch(s6.state, { kind: 'opened', socket: dial1 });
    expect(late.effects).toEqual([{ kind: 'closeSocket', socket: dial1 }]);
    expect(late.state.phase).toEqual({ kind: 'open', socket: dial2 });
  });
});
