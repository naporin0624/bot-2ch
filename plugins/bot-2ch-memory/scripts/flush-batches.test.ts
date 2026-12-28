import { describe, expect, it, vi } from 'vitest';

import type { FlushOutcome } from './flush.ts';
import { BATCH_WINDOW_MS, flushBatches, MAX_BATCHES, type BatchDeps } from './flush-batches.ts';

const POSTED: FlushOutcome = { kind: 'posted', trip: null };

const fakes = (outcomes: readonly FlushOutcome[], times: readonly number[] = [], startedAt = 0, windowMS = BATCH_WINDOW_MS) => {
  const pending = [...outcomes];
  const clock = [...times];
  const flush = vi.fn<() => Promise<FlushOutcome>>(async () => pending.shift() ?? POSTED);
  const saveTrip = vi.fn<(trip: string) => Promise<void>>(async () => undefined);
  const now = vi.fn<() => number>(() => clock.shift() ?? 0);
  const deps: BatchDeps = { flush, saveTrip, now, startedAt, windowMS };
  return { deps, flush, saveTrip };
};

describe('flushBatches', () => {
  it('keeps flushing while batches post or turn out empty, at most MAX_BATCHES times', async () => {
    const { deps, flush } = fakes([POSTED, { kind: 'empty' }, POSTED, POSTED, POSTED, POSTED, POSTED]);
    await flushBatches(deps);
    expect(MAX_BATCHES).toBe(5);
    expect(flush).toHaveBeenCalledTimes(5);
  });

  it.each([{ kind: 'nothing' }, { kind: 'failed' }] as const)('stops after $kind', async (outcome) => {
    const { deps, flush } = fakes([POSTED, outcome, POSTED]);
    await flushBatches(deps);
    expect(flush).toHaveBeenCalledTimes(2);
  });

  // A record the board refuses for good must not hold up the ones behind it (#256).
  it('goes on to the next batch after a refused record', async () => {
    const { deps, flush } = fakes([{ kind: 'refused', reason: 'tool VALIDATION_FAILED' }, POSTED, { kind: 'nothing' }]);
    await flushBatches(deps);
    expect(flush).toHaveBeenCalledTimes(3);
  });

  it('saves the trip a post answered with, and only that', async () => {
    const { deps, saveTrip } = fakes([{ kind: 'posted', trip: 'AbCdEfGhIj' }, POSTED, { kind: 'failed' }]);
    await flushBatches(deps);
    expect(saveTrip.mock.calls).toEqual([['AbCdEfGhIj']]);
  });

  it('saves the trip before it starts the next batch', async () => {
    const order: string[] = [];
    const deps: BatchDeps = {
      flush: async () => {
        order.push('flush');
        return order.length === 1 ? { kind: 'posted', trip: 'AbCdEfGhIj' } : { kind: 'failed' };
      },
      saveTrip: async () => {
        await new Promise((resolve) => setTimeout(resolve, 20));
        order.push('saved');
      },
      now: () => 0,
      startedAt: 0,
      windowMS: BATCH_WINDOW_MS,
    };
    await flushBatches(deps);
    expect(order).toEqual(['flush', 'saved', 'flush']);
  });

  it('starts no batch once BATCH_WINDOW_MS has passed since the start', async () => {
    const { deps, flush } = fakes([], [1000, 1000 + BATCH_WINDOW_MS - 1, 1000 + BATCH_WINDOW_MS], 1000);
    await flushBatches(deps);
    expect(BATCH_WINDOW_MS).toBe(120_000);
    expect(flush).toHaveBeenCalledTimes(2);
  });

  // The mod's flush has to end inside the 30 s $.session.waitUntil gives it.
  it('starts no batch once the window it is given has passed', async () => {
    const { deps, flush } = fakes([], [1000, 1000 + 9_999, 1000 + 10_000], 1000, 10_000);
    await flushBatches(deps);
    expect(flush).toHaveBeenCalledTimes(2);
  });
});
