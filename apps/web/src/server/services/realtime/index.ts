import { RateLimitedError, RealtimeUnavailableError } from '@bot-2ch/domain/errors';
import type { StorageUnavailableError } from '@bot-2ch/domain/errors';
import type { Principal } from '@bot-2ch/domain/model';
import { rateLimitKey } from '@bot-2ch/domain/rate-limit-key';
import { err, errAsync, ok, okAsync, ResultAsync } from 'neverthrow';
import type { Result } from 'neverthrow';
import type { RealtimeService, RoomRef } from '../types';
import { ADMISSION_RETRY_AFTER_MS, withRoomTag } from './admission';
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
  /** env.ENVIRONMENT: development spends one shared bucket. */
  readonly environment: string;
  /** Rate Limiting over connection attempts, keyed per principal across every room (the room caps open sockets). */
  readonly allowConnection: (key: string) => ResultAsync<boolean, StorageUnavailableError>;
};

export const ROOM_RETRY = { retry: { maxRetries: 4, timeoutMs: 5000 } } as const;

const unavailable = (cause: unknown) => new RealtimeUnavailableError({ cause });

/** Retry-After (seconds) of the room's 429, in ms. */
export const retryAfterMs = (header: string | null): number => {
  const seconds = Number(header ?? Number.NaN);
  return Number.isFinite(seconds) && seconds >= 0 ? seconds * 1000 : ADMISSION_RETRY_AFTER_MS;
};

const toConnected = (response: Response): Result<Response, RateLimitedError> => (response.status === 429 ? err(new RateLimitedError(retryAfterMs(response.headers.get('retry-after')))) : ok(response));

/** A failing limiter lets the attempt through: the room's own caps still bound the sockets. The key also tags the socket in the room. */
const allowed = (allowConnection: RealtimeDeps['allowConnection'], request: Request, key: string): ResultAsync<Request, RateLimitedError> =>
  allowConnection(key)
    .orElse((error) => {
      console.error('[realtime.connect] rate limit unavailable', error);
      return okAsync(true);
    })
    .andThen((allow) => (allow ? okAsync(withRoomTag(request, key)) : errAsync(new RateLimitedError(ADMISSION_RETRY_AFTER_MS))));

export const makeRealtimeService = ({ room, waitUntil, environment, allowConnection }: RealtimeDeps): RealtimeService => {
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
    connect: (ref, request, principal) =>
      checkOrigin(request)
        .asyncAndThen((checked) =>
          isWebSocketUpgrade(checked)
            ? allowed(allowConnection, checked, rateLimitKey('ws', principal, environment)).andThen((admitted) => fetchRoom(ref, admitted))
            : okAsync(new Response('expected a WebSocket upgrade', { status: 426 })),
        )
        .andThen(toConnected),
  };
};
