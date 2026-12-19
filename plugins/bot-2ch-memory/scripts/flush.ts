import type { MemoryConfig } from './config.ts';
import { renderDigest, type DigestMeta } from './digest.ts';
import { fx, transition, type FlushEffect, type FlushEvent, type FlushState } from './flush-machine.ts';
import { isKeyInUse, postedTrip, type MCPClient, type ToolError } from './mcp.ts';
import { tildeHome } from './events.ts';
import { redact } from './redact.ts';
import { claim, discard, restore } from './spool.ts';
import { summarize, type RunCommand } from './summarize.ts';
import { ensureThread, type ThreadCache } from './thread.ts';

export type FlushOutcome = { readonly kind: 'posted'; readonly trip: string | null } | { readonly kind: 'empty' } | { readonly kind: 'nothing' } | { readonly kind: 'failed' };

export type FlushDeps = {
  readonly dataDir: string;
  readonly sessionID: string;
  readonly client: MCPClient;
  readonly board: string;
  readonly author: string;
  readonly key: string;
  readonly cache: ThreadCache;
  readonly meta: DigestMeta;
  readonly summarizer: MemoryConfig['summarizer'];
  readonly run: RunCommand;
  readonly now: () => number;
};

type Failure = Extract<FlushEvent, { readonly kind: 'transientError' | 'fatalError' }>;
type PostEvent = Extract<FlushEvent, { readonly kind: 'posted' | 'threadFull' | 'threadGone' }> | Failure;
type Terminal = Extract<FlushEffect, { readonly kind: 'discard' | 'restore' | 'none' }>;
type Working = Exclude<FlushEffect, Terminal>;

/** What an effect fed back: the event for transition, the outcome it settles (if any) and, from claim, the bytes it read. */
type Step = { readonly event: FlushEvent; readonly outcome: FlushOutcome | null; readonly bytes?: number };

/** Effect results the terminal effects need; transition never reads them. */
type Carry = { readonly outcome: FlushOutcome | null; readonly bytes: number };

const fieldOf = (value: unknown, key: string): unknown => (typeof value === 'object' && value !== null ? Reflect.get(value, key) : undefined);

export const isTransient = (error: ToolError): boolean => {
  switch (error.kind) {
    case 'network':
      return true;
    case 'http':
      return error.status === 429 || error.status >= 500;
    case 'tool':
      return error.code === 'RATE_LIMITED' || fieldOf(error.body, 'retryable') === true;
    case 'protocol':
      return false;
    default: {
      const _exhaustive: never = error;
      return _exhaustive;
    }
  }
};

export const failureEvent = (error: ToolError): Failure => (isTransient(error) ? { kind: 'transientError' } : { kind: 'fatalError' });

const isThreadFull = (error: ToolError): boolean => error.kind === 'tool' && error.code === 'THREAD_FULL';

const isThreadGone = (error: ToolError): boolean => error.kind === 'tool' && (error.code === 'THREAD_NOT_FOUND' || error.code === 'THREAD_ARCHIVED');

/** A key already in use means the batch is on the board; a full or gone thread sends the batch back to resolving one. */
export const postFailureEvent = (error: ToolError, sentKey: string): PostEvent => {
  if (isKeyInUse(error, sentKey)) return { kind: 'posted' };
  if (isThreadFull(error)) return { kind: 'threadFull' };
  if (isThreadGone(error)) return { kind: 'threadGone' };
  return failureEvent(error);
};

const posted = (result: unknown): Step => ({ event: { kind: 'posted' }, outcome: { kind: 'posted', trip: postedTrip(result) } });

const eventOnly = (event: FlushEvent): Step => ({ event, outcome: null });

const bodyOf = async (material: string, deps: FlushDeps): Promise<string> => {
  if (deps.summarizer === 'none') return material;
  const summary = await summarize(material, deps.run);
  return summary === null ? material : tildeHome(redact(summary), deps.meta.home);
};

const runClaim = async (deps: FlushDeps): Promise<Step> => {
  const claimed = await claim(deps.dataDir, deps.sessionID, deps.key, deps.now);
  if (!claimed.ok || claimed.value === null) return { event: { kind: 'nothingToClaim' }, outcome: null };
  const { batchID, events, bytes } = claimed.value;
  const material = renderDigest(events, deps.meta);
  if (material === null) {
    await discard(deps.dataDir, batchID, deps.key, { sessionID: deps.sessionID, bytes });
    return { event: { kind: 'nothingToClaim' }, outcome: { kind: 'empty' } };
  }
  return { event: { kind: 'claimed', batchID, body: await bodyOf(material, deps) }, outcome: null, bytes };
};

const runResolve = async (deps: FlushDeps, effect: Extract<FlushEffect, { readonly kind: 'resolveThread' }>): Promise<Step> => {
  const resolved = await ensureThread(deps.client, deps.board, deps.author, deps.key, deps.cache, effect.past);
  return { event: resolved.ok ? { kind: 'threadResolved', threadID: resolved.value.threadID } : failureEvent(resolved.error), outcome: null };
};

const runPost = async (deps: FlushDeps, effect: Extract<FlushEffect, { readonly kind: 'post' }>): Promise<Step> => {
  const sent = await deps.client.call('post', { thread_id: effect.threadID, author: deps.author, body: effect.body, idempotency_key: effect.idempotencyKey });
  return sent.ok ? posted(sent.value) : eventOnly(postFailureEvent(sent.error, effect.idempotencyKey));
};

const runWorking = async (deps: FlushDeps, effect: Working): Promise<Step> => {
  switch (effect.kind) {
    case 'claim':
      return runClaim(deps);
    case 'resolveThread':
      return runResolve(deps, effect);
    case 'post':
      return runPost(deps, effect);
    default: {
      const _exhaustive: never = effect;
      return _exhaustive;
    }
  }
};

const settle = async (deps: FlushDeps, effect: Terminal, carry: Carry): Promise<FlushOutcome> => {
  switch (effect.kind) {
    case 'discard':
      await discard(deps.dataDir, effect.batchID, deps.key, { sessionID: deps.sessionID, bytes: carry.bytes });
      return carry.outcome ?? { kind: 'posted', trip: null };
    case 'restore':
      await restore(deps.dataDir, effect.batchID, deps.key, { sessionID: deps.sessionID, bytes: carry.bytes });
      return { kind: 'failed' };
    case 'none':
      return carry.outcome ?? { kind: 'nothing' };
    default: {
      const _exhaustive: never = effect;
      return _exhaustive;
    }
  }
};

const isTerminal = (effect: FlushEffect): effect is Terminal => effect.kind === 'discard' || effect.kind === 'restore' || effect.kind === 'none';

const step = async (deps: FlushDeps, state: FlushState, carry: Carry): Promise<FlushOutcome> => {
  const effect = fx(state);
  if (isTerminal(effect)) return settle(deps, effect, carry);
  const next = await runWorking(deps, effect);
  return step(deps, transition(state, next.event), { outcome: next.outcome ?? carry.outcome, bytes: next.bytes ?? carry.bytes });
};

/** Runs one batch through transition/fx until a terminal state; the machine owns attempts and order. */
export const runFlush = async (deps: FlushDeps): Promise<FlushOutcome> => step(deps, { kind: 'idle' }, { outcome: null, bytes: 0 });
