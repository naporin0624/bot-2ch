import { describe, expect, it } from 'vitest';
import { LAG_RETRY_MS, RECONNECT_BASE_MS, RECONNECT_CAP_MS, backoffDelay, fx, initialStream, isVisible, transition } from './thread-stream';
import type { StreamEffect, StreamEvent, StreamPhase, StreamPull, StreamState } from './thread-stream';

type Sock = { readonly id: number };
const sock: Sock = { id: 1 };
const other: Sock = { id: 2 };

const connecting = (attempt = 0, dial: 'requested' | 'started' = 'started'): StreamPhase<Sock> => ({ kind: 'connecting', attempt, dial });
const open = (socket: Sock = sock): StreamPhase<Sock> => ({ kind: 'open', socket });
const backoff = (attempt = 0, delayMs = 100, timer: 'requested' | 'started' = 'started'): StreamPhase<Sock> => ({ kind: 'backoff', attempt, delayMs, timer });
const closing = (socket: Sock = sock): StreamPhase<Sock> => ({ kind: 'closing', socket });
const hidden: StreamPhase<Sock> = { kind: 'hidden' };

const idle: StreamPull = { kind: 'idle' };
const requested: StreamPull = { kind: 'requested' };
const inflight = (afterNo = 5, followUp: 'none' | 'needed' = 'none'): StreamPull => ({ kind: 'inflight', afterNo, followUp });
const lagging = (timer: 'requested' | 'started' = 'started'): StreamPull => ({ kind: 'lagging', timer });

const st = (phase: StreamPhase<Sock>, pull: StreamPull = idle, lastSeenNo = 5, targetNo = 5): StreamState<Sock> => ({ phase, lastSeenNo, targetNo, pull });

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
    expect([RECONNECT_BASE_MS, RECONNECT_CAP_MS, LAG_RETRY_MS]).toEqual([500, 30_000, 1000]);
  });
});

describe('initialStream', () => {
  it('starts dialing from the SSR loader’s last no', () => {
    expect(initialStream<Sock>(12)).toEqual({ phase: connecting(0, 'requested'), lastSeenNo: 12, targetNo: 12, pull: idle });
  });
});

describe('isVisible', () => {
  it.each<{ phase: StreamPhase<Sock>; expected: boolean }>([
    { phase: connecting(), expected: true },
    { phase: open(), expected: true },
    { phase: backoff(), expected: true },
    { phase: closing(), expected: false },
    { phase: hidden, expected: false },
  ])('$phase.kind → $expected', ({ phase, expected }) => {
    expect(isVisible(phase)).toBe(expected);
  });
});

describe('transition: opened', () => {
  const opened: StreamEvent<Sock> = { kind: 'opened', socket: sock };
  run([
    { name: 'connecting → open, then pull (subscribe first)', state: st(connecting(2)), event: opened, expected: st(open(), requested) },
    { name: 'connecting with a pull in flight marks a follow-up', state: st(connecting(), inflight()), event: opened, expected: st(open(), inflight(5, 'needed')) },
    { name: 'connecting while lagging pulls now', state: st(connecting(), lagging()), event: opened, expected: st(open(), requested) },
    { name: 'connecting with a pull requested keeps it', state: st(connecting(), requested), event: opened, expected: st(open(), requested) },
    { name: 'open ignores a second open', state: st(open(other)), event: opened, expected: st(open(other)) },
    { name: 'backoff closes a late socket', state: st(backoff()), event: opened, expected: st(closing(sock)) },
    { name: 'closing ignores it', state: st(closing(other)), event: opened, expected: st(closing(other)) },
    { name: 'hidden closes a late socket without pulling', state: st(hidden), event: opened, expected: st(closing(sock)) },
  ]);
});

describe('transition: dropped', () => {
  const dropped = (socket: Sock, jitter = 0.5): StreamEvent<Sock> => ({ kind: 'dropped', socket, jitter });
  run([
    { name: 'connecting (dial failed) backs off at the same attempt', state: st(connecting(3)), event: dropped(sock), expected: st(backoff(3, 2000, 'requested')) },
    { name: 'open (current socket) backs off from attempt 0', state: st(open(sock)), event: dropped(sock, 0.4), expected: st(backoff(0, 200, 'requested')) },
    { name: 'open ignores an older socket', state: st(open(sock)), event: dropped(other), expected: st(open(sock)) },
    { name: 'backoff ignores it', state: st(backoff(1)), event: dropped(sock), expected: st(backoff(1)) },
    { name: 'closing ignores it', state: st(closing()), event: dropped(sock), expected: st(closing()) },
    { name: 'hidden ignores it', state: st(hidden), event: dropped(sock), expected: st(hidden) },
  ]);
});

describe('transition: retry', () => {
  const retry: StreamEvent<Sock> = { kind: 'retry' };
  run([
    { name: 'backoff → connecting with the next attempt', state: st(backoff(2)), event: retry, expected: st(connecting(3, 'requested')) },
    { name: 'connecting ignores it', state: st(connecting(1)), event: retry, expected: st(connecting(1)) },
    { name: 'open ignores it', state: st(open()), event: retry, expected: st(open()) },
    { name: 'closing ignores it', state: st(closing()), event: retry, expected: st(closing()) },
    { name: 'hidden ignores it (no reconnect while hidden)', state: st(hidden), event: retry, expected: st(hidden) },
  ]);
});

describe('transition: signaled', () => {
  const signaled = (lastNo: number): StreamEvent<Sock> => ({ kind: 'signaled', lastNo });
  run([
    { name: 'a newer lastNo raises the target and pulls', state: st(open()), event: signaled(9), expected: st(open(), requested, 5, 9) },
    { name: 'one past lastSeenNo pulls', state: st(open()), event: signaled(6), expected: st(open(), requested, 5, 6) },
    { name: 'during a pull it marks a follow-up', state: st(open(), inflight()), event: signaled(9), expected: st(open(), inflight(5, 'needed'), 5, 9) },
    { name: 'while lagging it pulls now', state: st(open(), lagging(), 5, 7), event: signaled(9), expected: st(open(), requested, 5, 9) },
    { name: 'an already seen lastNo changes nothing', state: st(open()), event: signaled(5), expected: st(open()) },
    { name: 'an old (reordered) lastNo keeps the higher target', state: st(open(), inflight(), 5, 9), event: signaled(7), expected: st(open(), inflight(5, 'needed'), 5, 9) },
    { name: 'an old lastNo below lastSeenNo does not pull', state: st(open(), idle, 5, 5), event: signaled(3), expected: st(open(), idle, 5, 5) },
  ]);
});

describe('transition: pulled', () => {
  const pulled = (lastNo: number | null, hasMore = false): StreamEvent<Sock> => ({ kind: 'pulled', lastNo, hasMore });
  run([
    { name: 'a page up to the target goes idle', state: st(open(), inflight(5), 5, 8), event: pulled(8), expected: st(open(), idle, 8, 8) },
    { name: 'a page past the target raises it', state: st(open(), inflight(5), 5, 5), event: pulled(7), expected: st(open(), idle, 7, 7) },
    { name: 'a page cut by the limit pulls again', state: st(open(), inflight(5), 5, 5), event: pulled(7, true), expected: st(open(), requested, 7, 7) },
    { name: 'a page short of the target pulls again', state: st(open(), inflight(5), 5, 9), event: pulled(7), expected: st(open(), requested, 7, 9) },
    { name: 'a follow-up pulls again', state: st(open(), inflight(5, 'needed'), 5, 5), event: pulled(6), expected: st(open(), requested, 6, 6) },
    { name: 'an empty page at the target goes idle', state: st(open(), inflight(5), 5, 5), event: pulled(null), expected: st(open(), idle, 5, 5) },
    { name: 'an empty page with a follow-up pulls again', state: st(open(), inflight(5, 'needed'), 5, 5), event: pulled(null), expected: st(open(), requested, 5, 5) },
    { name: 'an empty page below the target lags (lastSeenNo stays)', state: st(open(), inflight(5), 5, 9), event: pulled(null), expected: st(open(), lagging('requested'), 5, 9) },
    { name: 'a stale page below the target lags too', state: st(open(), inflight(5), 5, 9), event: pulled(4), expected: st(open(), lagging('requested'), 5, 9) },
    { name: 'a response while hidden still applies', state: st(hidden, inflight(5), 5, 5), event: pulled(6), expected: st(hidden, idle, 6, 6) },
    { name: 'idle ignores a response', state: st(open(), idle), event: pulled(9), expected: st(open(), idle) },
    { name: 'requested ignores a response', state: st(open(), requested), event: pulled(9), expected: st(open(), requested) },
    { name: 'lagging ignores a response', state: st(open(), lagging()), event: pulled(9), expected: st(open(), lagging()) },
  ]);
});

describe('transition: pullFailed / lagRetry', () => {
  const failed: StreamEvent<Sock> = { kind: 'pullFailed' };
  const lagRetry: StreamEvent<Sock> = { kind: 'lagRetry' };
  run([
    { name: 'a failed pull lags', state: st(open(), inflight()), event: failed, expected: st(open(), lagging('requested')) },
    { name: 'pullFailed: idle ignores it', state: st(open(), idle), event: failed, expected: st(open(), idle) },
    { name: 'pullFailed: requested ignores it', state: st(open(), requested), event: failed, expected: st(open(), requested) },
    { name: 'pullFailed: lagging ignores it', state: st(open(), lagging()), event: failed, expected: st(open(), lagging()) },
    { name: 'lagRetry pulls again', state: st(open(), lagging()), event: lagRetry, expected: st(open(), requested) },
    { name: 'lagRetry: idle ignores it', state: st(open(), idle), event: lagRetry, expected: st(open(), idle) },
    { name: 'lagRetry: requested ignores it', state: st(open(), requested), event: lagRetry, expected: st(open(), requested) },
    { name: 'lagRetry: inflight ignores it', state: st(open(), inflight()), event: lagRetry, expected: st(open(), inflight()) },
  ]);
});

describe('transition: visible / hidden / online / tick', () => {
  const visible: StreamEvent<Sock> = { kind: 'visible' };
  const hide: StreamEvent<Sock> = { kind: 'hidden' };
  const online: StreamEvent<Sock> = { kind: 'online' };
  const tick: StreamEvent<Sock> = { kind: 'tick' };
  run([
    { name: 'visible: hidden reconnects from attempt 0 and pulls', state: st(hidden, idle), event: visible, expected: st(connecting(0, 'requested'), requested) },
    { name: 'visible: hidden with a pull in flight marks a follow-up', state: st(hidden, inflight()), event: visible, expected: st(connecting(0, 'requested'), inflight(5, 'needed')) },
    { name: 'visible: already visible changes nothing', state: st(open(), idle), event: visible, expected: st(open(), idle) },
    { name: 'visible: closing changes nothing', state: st(closing(), idle), event: visible, expected: st(closing(), idle) },
    { name: 'hidden: open closes its socket', state: st(open(sock)), event: hide, expected: st(closing(sock)) },
    { name: 'hidden: connecting stops', state: st(connecting(2)), event: hide, expected: st(hidden) },
    { name: 'hidden: backoff stops', state: st(backoff(2)), event: hide, expected: st(hidden) },
    { name: 'hidden: closing stays', state: st(closing()), event: hide, expected: st(closing()) },
    { name: 'hidden: hidden stays', state: st(hidden), event: hide, expected: st(hidden) },
    { name: 'hidden: a lagging retry stops', state: st(open(), lagging()), event: hide, expected: st(closing(), idle) },
    { name: 'hidden: an in-flight pull continues', state: st(open(), inflight()), event: hide, expected: st(closing(), inflight()) },
    { name: 'online: backoff reconnects now and pulls', state: st(backoff(4)), event: online, expected: st(connecting(0, 'requested'), requested) },
    { name: 'online: open pulls', state: st(open()), event: online, expected: st(open(), requested) },
    { name: 'online: connecting pulls', state: st(connecting(1)), event: online, expected: st(connecting(1), requested) },
    { name: 'online: hidden stays put', state: st(hidden), event: online, expected: st(hidden) },
    { name: 'online: closing stays put', state: st(closing()), event: online, expected: st(closing()) },
    { name: 'tick: open pulls', state: st(open()), event: tick, expected: st(open(), requested) },
    { name: 'tick: during a pull marks a follow-up', state: st(open(), inflight()), event: tick, expected: st(open(), inflight(5, 'needed')) },
    { name: 'tick: backoff still pulls over HTTP', state: st(backoff()), event: tick, expected: st(backoff(), requested) },
    { name: 'tick: hidden does nothing', state: st(hidden), event: tick, expected: st(hidden) },
    { name: 'tick: closing does nothing', state: st(closing()), event: tick, expected: st(closing()) },
  ]);
});

describe('transition: issued (the driver ran fx)', () => {
  const issued: StreamEvent<Sock> = { kind: 'issued' };
  run([
    { name: 'a requested dial starts', state: st(connecting(1, 'requested')), event: issued, expected: st(connecting(1, 'started')) },
    { name: 'a requested retry timer starts', state: st(backoff(1, 300, 'requested')), event: issued, expected: st(backoff(1, 300, 'started')) },
    { name: 'closing → hidden', state: st(closing()), event: issued, expected: st(hidden) },
    { name: 'open stays', state: st(open()), event: issued, expected: st(open()) },
    { name: 'hidden stays', state: st(hidden), event: issued, expected: st(hidden) },
    { name: 'a requested pull goes in flight after lastSeenNo', state: st(open(), requested, 7, 9), event: issued, expected: st(open(), inflight(7, 'none'), 7, 9) },
    { name: 'a requested lag timer starts', state: st(open(), lagging('requested')), event: issued, expected: st(open(), lagging('started')) },
    { name: 'idle stays', state: st(open(), idle), event: issued, expected: st(open(), idle) },
    { name: 'inflight stays', state: st(open(), inflight(3, 'needed')), event: issued, expected: st(open(), inflight(3, 'needed')) },
  ]);
});

describe('fx', () => {
  it.each<{ name: string; state: StreamState<Sock>; expected: readonly StreamEffect<Sock>[] }>([
    { name: 'connecting (requested) connects', state: st(connecting(0, 'requested')), expected: [{ kind: 'connect' }] },
    { name: 'connecting (started) does nothing', state: st(connecting(0, 'started')), expected: [] },
    { name: 'open does nothing', state: st(open()), expected: [] },
    { name: 'backoff (requested) schedules the retry', state: st(backoff(2, 1234, 'requested')), expected: [{ kind: 'scheduleRetry', delayMs: 1234 }] },
    { name: 'backoff (started) does nothing', state: st(backoff(2, 1234, 'started')), expected: [] },
    { name: 'closing closes the socket', state: st(closing(other)), expected: [{ kind: 'closeSocket', socket: other }] },
    { name: 'hidden does nothing', state: st(hidden), expected: [] },
    { name: 'a requested pull pulls after lastSeenNo', state: st(open(), requested, 7, 9), expected: [{ kind: 'pull', afterNo: 7 }] },
    { name: 'inflight does nothing', state: st(open(), inflight()), expected: [] },
    { name: 'lagging (requested) schedules the pull retry', state: st(open(), lagging('requested')), expected: [{ kind: 'schedulePullRetry', delayMs: LAG_RETRY_MS }] },
    { name: 'lagging (started) does nothing', state: st(open(), lagging('started')), expected: [] },
    { name: 'connection effects come before the pull', state: st(connecting(0, 'requested'), requested, 3, 3), expected: [{ kind: 'connect' }, { kind: 'pull', afterNo: 3 }] },
  ])('$name', ({ state, expected }) => {
    expect(fx(state)).toEqual(expected);
  });
});

describe('driver loop: one pull per trigger (single flight)', () => {
  const dispatch = (state: StreamState<Sock>, event: StreamEvent<Sock>): { readonly state: StreamState<Sock>; readonly effects: readonly StreamEffect<Sock>[] } => {
    const next = transition(state, event);
    return { state: transition(next, { kind: 'issued' }), effects: fx(next) };
  };

  it('signals during a pull do not start a second pull', () => {
    const a = dispatch(st(open()), { kind: 'signaled', lastNo: 6 });
    const b = dispatch(a.state, { kind: 'signaled', lastNo: 7 });
    const c = dispatch(b.state, { kind: 'pulled', lastNo: 6, hasMore: false });
    const d = dispatch(c.state, { kind: 'pulled', lastNo: 7, hasMore: false });
    expect([a.effects, b.effects, c.effects, d.effects]).toEqual([[{ kind: 'pull', afterNo: 5 }], [], [{ kind: 'pull', afterNo: 6 }], []]);
    expect(d.state).toEqual(st(open(), idle, 7, 7));
  });
});

describe('unknown kinds pass through unchanged', () => {
  const bogusPhase = { kind: 'bogus' } as unknown as StreamPhase<Sock>;
  const bogusPull = { kind: 'bogus' } as unknown as StreamPull;
  const bogusEvent = { kind: 'bogus' } as unknown as StreamEvent<Sock>;
  const events: readonly StreamEvent<Sock>[] = [
    { kind: 'opened', socket: sock },
    { kind: 'dropped', socket: sock, jitter: 0 },
    { kind: 'retry' },
    { kind: 'hidden' },
    { kind: 'online' },
    { kind: 'issued' },
  ];

  it('transition(unknown event)', () => {
    expect(transition(st(open()), bogusEvent)).toBe(bogusEvent);
  });

  it.each(events)('an unknown phase survives $kind', (event) => {
    expect(transition(st(bogusPhase), event).phase).toBe(bogusPhase);
  });

  it.each<StreamEvent<Sock>>([
    { kind: 'opened', socket: sock },
    { kind: 'signaled', lastNo: 9 },
    { kind: 'pulled', lastNo: 9, hasMore: false },
    { kind: 'pullFailed' },
    { kind: 'lagRetry' },
    { kind: 'hidden' },
    { kind: 'issued' },
  ])('an unknown pull survives $kind', (event) => {
    expect(transition(st(connecting(), bogusPull), event).pull).toBe(bogusPull);
  });

  it('isVisible(unknown phase)', () => {
    expect(isVisible(bogusPhase)).toBe(bogusPhase);
  });

  it('visible with an unknown phase', () => {
    expect(transition(st(bogusPhase), { kind: 'visible' })).toEqual(st(bogusPhase));
  });

  it('fx(unknown phase and pull)', () => {
    expect(fx(st(bogusPhase, bogusPull))).toEqual([bogusPhase, bogusPull]);
  });
});
