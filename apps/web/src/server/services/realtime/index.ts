import { RateLimitedError, RealtimeUnavailableError } from '@bot-2ch/domain/errors';
import { err, ok, okAsync, ResultAsync } from 'neverthrow';
import type { Result } from 'neverthrow';
import type { RealtimeService, RoomRef } from '../types';
import { ADMISSION_RETRY_AFTER_MS } from './admission';
import { checkOrigin, isWebSocketUpgrade } from './origin';
import { roomDeliveries, roomName } from './route-signal';
import type { RoomCall } from './route-signal';

// RealtimeService over the Room DO (design spec §2.3). Retries are the runtime's (automatic retries with the
// stub's retry options, notify marked retryable() in the DO); nothing here loops.

/** The RoomDO methods this service calls. env.ROOM satisfies RoomNamespace. */
export interface RoomStub {
  notify(call: RoomCall): Promise<void>;
  fetch(request: Request): Promise<Response>;
}

export interface RoomNamespace {
  getByName(name: string, options: typeof ROOM_RETRY): RoomStub;
}

export type RealtimeDeps = {
  readonly room: RoomNamespace;
  /** ExecutionContext.waitUntil: notify runs after the write's response. */
  readonly waitUntil: (promise: Promise<unknown>) => void;
};

export const ROOM_RETRY = { retry: { maxRetries: 4, timeoutMs: 5000 } } as const;

const unavailable = (cause: unknown) => new RealtimeUnavailableError({ cause });

/** Retry-After (seconds) of the room's 429, in ms. */
export const retryAfterMs = (header: string | null): number => {
  const seconds = Number(header ?? Number.NaN);
  return Number.isFinite(seconds) && seconds >= 0 ? seconds * 1000 : ADMISSION_RETRY_AFTER_MS;
};

const toConnected = (response: Response): Result<Response, RateLimitedError> => (response.status === 429 ? err(new RateLimitedError(retryAfterMs(response.headers.get('retry-after')))) : ok(response));

export const makeRealtimeService = ({ room, waitUntil }: RealtimeDeps): RealtimeService => {
  const stub = (ref: RoomRef): RoomStub => room.getByName(roomName(ref), ROOM_RETRY);
  const notifyRoom = ResultAsync.fromThrowable(async (ref: RoomRef, call: RoomCall) => stub(ref).notify(call), unavailable);
  const fetchRoom = ResultAsync.fromThrowable(async (ref: RoomRef, request: Request) => stub(ref).fetch(request), unavailable);

  const deliver = async (ref: RoomRef, call: RoomCall): Promise<void> =>
    notifyRoom(ref, call).match(
      () => undefined,
      (error) => console.error('[realtime.notify]', roomName(ref), error),
    );

  return {
    notify: (signal) => {
      for (const { room: ref, call } of roomDeliveries(signal)) waitUntil(deliver(ref, call));
      return okAsync(undefined);
    },
    connect: (ref, request) =>
      checkOrigin(request)
        .asyncAndThen((checked) => (isWebSocketUpgrade(checked) ? fetchRoom(ref, checked) : okAsync(new Response('expected a WebSocket upgrade', { status: 426 }))))
        .andThen(toConnected),
  };
};
