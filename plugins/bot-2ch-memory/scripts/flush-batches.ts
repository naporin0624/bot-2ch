import type { FlushOutcome } from './flush.ts';

export const MAX_BATCHES = 5;
export const BATCH_WINDOW_MS = 120_000;

export type BatchDeps = {
  readonly flush: () => Promise<FlushOutcome>;
  readonly saveTrip: (trip: string) => Promise<unknown>;
  readonly now: () => number;
  readonly startedAt: number;
  /** No batch starts this long after startedAt: BATCH_WINDOW_MS for the flush child, less in the mod. */
  readonly windowMS: number;
};

const shouldContinue = (outcome: FlushOutcome): boolean => outcome.kind === 'posted' || outcome.kind === 'empty' || outcome.kind === 'refused';

// A batch that posted, held nothing or was refused may have another behind it; a failure waits for the next Stop.
const flushFrom = async (deps: BatchDeps, left: number): Promise<void> => {
  if (left === 0 || deps.now() - deps.startedAt >= deps.windowMS) return;
  const outcome = await deps.flush();
  if (outcome.kind === 'posted' && outcome.trip !== null) await deps.saveTrip(outcome.trip);
  if (shouldContinue(outcome)) await flushFrom(deps, left - 1);
};

/** At most MAX_BATCHES batches, and none started after windowMS. */
export const flushBatches = (deps: BatchDeps): Promise<void> => flushFrom(deps, MAX_BATCHES);
