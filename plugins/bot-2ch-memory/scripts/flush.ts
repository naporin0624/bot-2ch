import type { Agent, MemoryConfig } from './config.ts';
import { bodyOf, closeOpenFence, digestOf, repeatingProse, type Digest, type DigestMeta } from './digest.ts';
import { fx, transition, type FlushEffect, type FlushEvent, type FlushState } from './flush-machine.ts';
import { isKeyInUse, postedNo, postedTrip, type MCPClient, type ToolError } from './mcp.ts';
import { tildeHome } from './events.ts';
import { redact } from './redact.ts';
import { notedPost, noteRequest } from './request-notes.ts';
import type { Result } from './result.ts';
import { claim, discard, restore, sessionOfBatch, type ClaimedBatch } from './spool.ts';
import type { PlatformFS } from './platform.ts';
import type { Summarizer } from './summarize.ts';
import { ensureThread, type ThreadCache } from './thread.ts';
import { fieldOf } from './values.ts';

export type FlushOutcome =
  | { readonly kind: 'posted'; readonly trip: string | null }
  | { readonly kind: 'empty' }
  | { readonly kind: 'nothing' }
  | { readonly kind: 'failed'; readonly reason?: string };

export type FlushDeps = {
  readonly fs: PlatformFS;
  readonly dataDir: string;
  readonly sessionID: string;
  readonly client: MCPClient;
  readonly board: string;
  readonly author: string;
  readonly key: string;
  readonly cache: ThreadCache;
  /** A batch without a meta line is labelled with this agent: the data dir, and so the spool, belongs to one agent. */
  readonly agent: Agent;
  readonly home: string;
  readonly summarizer: MemoryConfig['summarizer'];
  /** Asked only when summarizer is 'claude': `claude -p` for Codex, `$.model.complete` in the mod. */
  readonly summarize: Summarizer;
  readonly now: () => number;
};

type Failure = Extract<FlushEvent, { readonly kind: 'transientError' | 'fatalError' }>;
type PostEvent = Extract<FlushEvent, { readonly kind: 'posted' | 'threadFull' | 'threadGone' | 'threadRefused' }> | Failure;
type Terminal = Extract<FlushEffect, { readonly kind: 'discard' | 'restore' | 'none' }>;
type Working = Exclude<FlushEffect, Terminal>;

/** What an effect fed back: the event for transition, the outcome it settles (if any) and, from claim, the bytes it read. */
type Step = { readonly event: FlushEvent; readonly outcome: FlushOutcome | null; readonly bytes?: number; readonly repeatable?: Repeatable };

/** A turn whose request may be on the thread already; which thread is known only when posting. */
type Repeatable = { readonly digest: Digest; readonly request: string };

/** Effect results the terminal effects need; transition never reads them. */
type Carry = { readonly outcome: FlushOutcome | null; readonly bytes: number; readonly repeatable?: Repeatable };

export const isTransient = (error: ToolError): boolean => {
  switch (error.kind) {
    case 'network':
      return true;
    case 'http':
      return error.status === 429 || error.status >= 500;
    case 'tool':
      return error.code === 'RATE_LIMITED' || fieldOf(error.body, 'retryable') === true;
    case 'protocol':
    case 'unauthorized':
      return false;
    default: {
      const _exhaustive: never = error;
      return _exhaustive;
    }
  }
};

export const failureEvent = (error: ToolError): Failure => (isTransient(error) ? { kind: 'transientError' } : { kind: 'fatalError' });

const isThreadFull = (error: ToolError): boolean => error.kind === 'tool' && error.code === 'THREAD_FULL';

const isRefusedByRules = (error: ToolError): boolean => error.kind === 'tool' && error.code === 'THREAD_RULES_NOT_MET';

const isThreadGone = (error: ToolError): boolean => error.kind === 'tool' && (error.code === 'THREAD_NOT_FOUND' || error.code === 'THREAD_ARCHIVED');

/** A key already in use means the batch is on the board; a full, gone or refusing thread sends the batch back to resolving one. */
export const postFailureEvent = (error: ToolError, sentKey: string): PostEvent => {
  if (isKeyInUse(error, sentKey)) return { kind: 'posted' };
  if (isThreadFull(error)) return { kind: 'threadFull' };
  if (isThreadGone(error)) return { kind: 'threadGone' };
  if (isRefusedByRules(error)) return { kind: 'threadRefused' };
  return failureEvent(error);
};

const posted = (result: unknown): Step => ({ event: { kind: 'posted' }, outcome: { kind: 'posted', trip: postedTrip(result) } });

const eventOnly = (event: FlushEvent): Step => ({ event, outcome: null });

/** A summary replaces only the prose; the file names and the footer stay as the digest wrote them. */
const proseOf = async (digest: Digest, deps: FlushDeps): Promise<string | null> => {
  if (digest.prose === null || deps.summarizer === 'none') return digest.prose;
  const summary = await deps.summarize(digest.material);
  return summary.ok ? closeOpenFence(tildeHome(redact(summary.value), deps.home)) : digest.prose;
};

/** A batch is labelled with the session that spooled it; one without a meta line claims no model it cannot know. */
const digestMetaOf = (batch: ClaimedBatch, deps: FlushDeps): DigestMeta => ({ ...(batch.meta ?? { sessionID: sessionOfBatch(batch.batchID), agent: deps.agent, model: null }), home: deps.home });

const runClaim = async (deps: FlushDeps): Promise<Step> => {
  const claimed = await claim(deps.fs, deps.dataDir, deps.sessionID, deps.key, deps.now);
  if (!claimed.ok || claimed.value === null) return { event: { kind: 'nothingToClaim' }, outcome: null };
  const { batchID, events, bytes } = claimed.value;
  const digest = digestOf(events, digestMetaOf(claimed.value, deps));
  if (digest === null) {
    await discard(deps.fs, deps.dataDir, batchID, deps.key, { sessionID: deps.sessionID, bytes });
    return { event: { kind: 'nothingToClaim' }, outcome: { kind: 'empty' } };
  }
  const prose = await proseOf(digest, deps);
  const repeatable = digest.request === null || prose !== digest.prose ? {} : { repeatable: { digest, request: digest.request } };
  return { event: { kind: 'claimed', batchID, body: bodyOf(digest, prose) }, outcome: null, bytes, ...repeatable };
};

const runResolve = async (deps: FlushDeps, effect: Extract<FlushEffect, { readonly kind: 'resolveThread' }>): Promise<Step> => {
  const resolved = await ensureThread(deps.client, deps.board, deps.author, deps.key, deps.cache, effect.past);
  if (resolved.ok) return eventOnly({ kind: 'threadResolved', threadID: resolved.value.threadID });
  // Every call of such a lookup went well, so the outcome carries the reason the last call cannot tell.
  if (resolved.error.kind === 'listingIncomplete') return { event: { kind: 'fatalError' }, outcome: { kind: 'failed', reason: resolved.error.message } };
  return eventOnly(failureEvent(resolved.error));
};

type PostEffect = Extract<FlushEffect, { readonly kind: 'post' }>;

const sendPost = async (deps: FlushDeps, effect: PostEffect, body: string): Promise<Result<unknown, ToolError>> =>
  deps.client.call('post', { thread_id: effect.threadID, author: deps.author, body, idempotency_key: effect.idempotencyKey });

/** Writes a long request whole once per thread; later posts name the post that holds it. */
const sendRepeatable = async (deps: FlushDeps, effect: PostEffect, { digest, request }: Repeatable): Promise<Result<unknown, ToolError>> => {
  const { fs, dataDir, key } = deps;
  const { threadID } = effect;
  const heldBy = await notedPost(fs, dataDir, key, { request, threadID });
  if (heldBy !== null) return sendPost(deps, effect, bodyOf(digest, repeatingProse(digest, { request, no: heldBy })));
  const sent = await sendPost(deps, effect, effect.body);
  const no = sent.ok ? postedNo(sent.value) : null;
  if (no !== null) await noteRequest(fs, dataDir, key, { request, threadID, no });
  return sent;
};

const runPost = async (deps: FlushDeps, effect: PostEffect, repeatable: Repeatable | undefined): Promise<Step> => {
  const sent = await (repeatable === undefined ? sendPost(deps, effect, effect.body) : sendRepeatable(deps, effect, repeatable));
  return sent.ok ? posted(sent.value) : eventOnly(postFailureEvent(sent.error, effect.idempotencyKey));
};

const runWorking = async (deps: FlushDeps, effect: Working, { repeatable }: Carry): Promise<Step> => {
  switch (effect.kind) {
    case 'claim':
      return runClaim(deps);
    case 'resolveThread':
      return runResolve(deps, effect);
    case 'post':
      return runPost(deps, effect, repeatable);
    default: {
      const _exhaustive: never = effect;
      return _exhaustive;
    }
  }
};

const settle = async (deps: FlushDeps, effect: Terminal, carry: Carry): Promise<FlushOutcome> => {
  switch (effect.kind) {
    case 'discard':
      await discard(deps.fs, deps.dataDir, effect.batchID, deps.key, { sessionID: deps.sessionID, bytes: carry.bytes });
      return carry.outcome ?? { kind: 'posted', trip: null };
    case 'restore':
      await restore(deps.fs, deps.dataDir, effect.batchID, deps.key, { sessionID: deps.sessionID, bytes: carry.bytes });
      return carry.outcome?.kind === 'failed' ? carry.outcome : { kind: 'failed' };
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
  const next = await runWorking(deps, effect, carry);
  return step(deps, transition(state, next.event), { outcome: next.outcome ?? carry.outcome, bytes: next.bytes ?? carry.bytes, repeatable: next.repeatable ?? carry.repeatable });
};

/** Runs one batch through transition/fx until a terminal state; the machine owns attempts and order. */
export const runFlush = async (deps: FlushDeps): Promise<FlushOutcome> => step(deps, { kind: 'idle' }, { outcome: null, bytes: 0 });
