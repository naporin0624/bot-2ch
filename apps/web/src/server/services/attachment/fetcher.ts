import { AttachmentDeniedError, AttachmentTooLargeError } from '@bot-2ch/domain/errors';
import { ResultAsync, errAsync, okAsync } from 'neverthrow';
import { checkURL, isPublicAddress } from './ip-guard';
import { fx, start, transition } from './url-fetch';
import type { FetchFailure, FetchResponse, UrlFetch, UrlFetchEffect, UrlFetchEvent } from './url-fetch';

export const FETCH_TIMEOUT_MS = 10_000;

export type FetchPorts = {
  /** Every address the name resolves to (A and AAAA); rejects when it resolves to nothing. */
  readonly resolve: (hostname: string) => Promise<readonly string[]>;
  /** fetch with `redirect: 'manual'`. */
  readonly request: (url: URL, signal: AbortSignal) => Promise<Response>;
  readonly timeoutMs: number;
};

/** A body of known size, ready to stream into R2; `failed` tells whether the source broke while it was read. */
export type FetchedBody = { readonly body: ReadableStream<Uint8Array>; readonly length: number; readonly failed: () => boolean };

type FetchError = AttachmentDeniedError | AttachmentTooLargeError;

const resolvesPublic = async (hostname: string, resolve: FetchPorts['resolve']): Promise<boolean> => {
  try {
    const addresses = await resolve(hostname);
    return addresses.length > 0 && addresses.every(isPublicAddress);
  } catch {
    return false;
  }
};

/** fx check: the URL rules, then the addresses of an IP literal or of every DNS answer. */
export const isSafeURL = async (url: URL, resolve: FetchPorts['resolve']): Promise<boolean> => {
  const host = checkURL(url);
  switch (host.kind) {
    case 'unsafe':
      return false;
    case 'address':
      return isPublicAddress(host.address);
    case 'name':
      return resolvesPublic(host.hostname, resolve);
    default: {
      const _exhaustive: never = host;
      return _exhaustive;
    }
  }
};

/** The runtime decodes gzip / br bodies but keeps the encoded content-length, so an encoded length means nothing. */
const isEncoded = (response: Response): boolean => {
  const encoding = (response.headers.get('content-encoding') ?? '').trim().toLowerCase();
  return encoding !== '' && encoding !== 'identity';
};

const declaredLength = (response: Response): number | undefined => {
  if (isEncoded(response)) return undefined;
  const raw = response.headers.get('content-length') ?? '';
  return /^[0-9]+$/.test(raw) ? Number(raw) : undefined;
};

/** A Response as the automaton reads it; bodies we do not keep are cancelled. */
export const toFetchResponse = async (response: Response): Promise<FetchResponse> => {
  const location = response.headers.get('location');
  if (response.status >= 300 && response.status < 400 && location !== null) {
    await response.body?.cancel();
    return { kind: 'redirect', location };
  }
  if (response.status >= 200 && response.status < 300 && response.body !== null) return { kind: 'ok', length: declaredLength(response), body: response.body };
  await response.body?.cancel();
  return { kind: 'error' };
};

const request = async (url: URL, ports: FetchPorts, signal: AbortSignal): Promise<FetchResponse> => {
  try {
    return await toFetchResponse(await ports.request(url, signal));
  } catch {
    return { kind: 'error' };
  }
};

const run = async (effect: UrlFetchEffect, ports: FetchPorts, signal: AbortSignal): Promise<UrlFetchEvent> => {
  switch (effect.kind) {
    case 'check':
      return { kind: 'checked', safe: await isSafeURL(effect.url, ports.resolve) };
    case 'request':
      return { kind: 'responded', response: await request(effect.url, ports, signal) };
    default: {
      const _exhaustive: never = effect;
      return _exhaustive;
    }
  }
};

/** The driver: run fx(state), feed the outcome back as an event, until nothing is left to do. */
export const drive = async (url: URL, ports: FetchPorts, maxBytes: number): Promise<UrlFetch> => {
  const signal = AbortSignal.timeout(ports.timeoutMs);
  let state = start(url);
  let effects = fx(state);
  while (effects.length > 0) {
    for (const effect of effects) state = transition(state, await run(effect, ports, signal), maxBytes);
    effects = fx(state);
  }
  return state;
};

const toError = (failure: FetchFailure, maxBytes: number): FetchError => {
  switch (failure.kind) {
    case 'unsafe':
      return new AttachmentDeniedError('unsafe-url');
    case 'tooManyRedirects':
    case 'error':
      return new AttachmentDeniedError('fetch-failed');
    case 'tooLarge':
      return new AttachmentTooLargeError(failure.bytes, maxBytes);
    default: {
      const _exhaustive: never = failure;
      return _exhaustive;
    }
  }
};

type Collected = { readonly chunks: readonly Uint8Array[]; readonly bytes: number };

/** Reads a stream of unknown length, stopping as soon as it passes `maxBytes`. */
export const readCapped = async (body: ReadableStream<Uint8Array>, maxBytes: number): Promise<Collected> => {
  const reader = body.getReader();
  let collected: Collected = { chunks: [], bytes: 0 };
  for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) {
    collected = { chunks: [...collected.chunks, chunk.value], bytes: collected.bytes + chunk.value.length };
    if (collected.bytes > maxBytes) {
      await reader.cancel();
      return collected;
    }
  }
  return collected;
};

export const streamOf = (chunks: readonly Uint8Array[]): ReadableStream<Uint8Array> =>
  new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(chunk);
      controller.close();
    },
  });

const NEVER_FAILED = (): boolean => false;

/** The source ended before (or ran past) the length it declared. */
export class SourceLengthMismatchError extends Error {
  override readonly name = 'SourceLengthMismatchError';

  constructor(
    readonly declared: number,
    readonly received: number,
  ) {
    super(`the source declared ${declared} bytes and sent ${received}`);
  }
}

/**
 * The source as R2 reads it, remembering whether the source itself broke (it errored, e.g. the timeout
 * mid-body, or sent other than `declared` bytes): that is the sender's fault (fetch-failed), not a storage
 * outage worth retrying.
 */
export const watchSource = (source: ReadableStream<Uint8Array>, declared: number): { readonly body: ReadableStream<Uint8Array>; readonly failed: () => boolean } => {
  const reader = source.getReader();
  let broken = false;
  let received = 0;
  const fail = (controller: ReadableStreamDefaultController<Uint8Array>, error: unknown): void => {
    broken = true;
    controller.error(error);
  };
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const chunk = await reader.read();
        if (chunk.done) {
          if (received === declared) controller.close();
          else fail(controller, new SourceLengthMismatchError(declared, received));
          return;
        }
        received = received + chunk.value.length;
        if (received > declared) fail(controller, new SourceLengthMismatchError(declared, received));
        else controller.enqueue(chunk.value);
      } catch (error) {
        fail(controller, error);
      }
    },
    async cancel(reason) {
      await reader.cancel(reason);
    },
  });
  return { body, failed: () => broken };
};

/** A length is needed for R2: a body without one is read (up to the cap) first. */
const sizedBody = (state: Extract<UrlFetch, { kind: 'fetched' }>, maxBytes: number): ResultAsync<FetchedBody, FetchError> => {
  if (state.length !== undefined) return okAsync({ ...watchSource(state.body, state.length), length: state.length });
  return ResultAsync.fromPromise(readCapped(state.body, maxBytes), () => new AttachmentDeniedError('fetch-failed')).andThen((collected) =>
    collected.bytes > maxBytes ? errAsync(new AttachmentTooLargeError(collected.bytes, maxBytes)) : okAsync({ body: streamOf(collected.chunks), length: collected.bytes, failed: NEVER_FAILED }),
  );
};

export const fetchAttachment = (url: URL, ports: FetchPorts, maxBytes: number): ResultAsync<FetchedBody, FetchError> =>
  ResultAsync.fromPromise(drive(url, ports, maxBytes), () => new AttachmentDeniedError('fetch-failed')).andThen((state): ResultAsync<FetchedBody, FetchError> => {
    switch (state.kind) {
      case 'fetched':
        return sizedBody(state, maxBytes);
      case 'failed':
        return errAsync(toError(state.failure, maxBytes));
      case 'checking':
      case 'fetching':
        return errAsync(new AttachmentDeniedError('fetch-failed'));
      default: {
        const _exhaustive: never = state;
        return _exhaustive;
      }
    }
  });
