// Thread Room DO automaton (design spec §2.3; the room side of specs/realtime-catchup.qnt).
// The DO hibernates, so it keeps no state field: each handler rebuilds the state with restoreRoom(lastNo from
// ctx.storage), runs one transition, runs fx once, and drops the state. Pings are answered by
// setWebSocketAutoResponse; one that still reaches the DO is ignored. Clients only listen, so any other frame
// closes its socket with 1008 (specs/room.qnt).

/** `deleted` says post `no` was deleted; it is relayed, never stored (the client re-reads the post). */
export type RoomSignal = { readonly type: 'posted'; readonly lastNo: number } | { readonly type: 'deleted'; readonly no: number };

/** A client frame as the room reads it: the heartbeat text, or anything else. */
export type RoomFrame = 'ping' | 'other';

/** S is the socket handle (WebSocket in the DO). */
export type RoomState<S> =
  | { readonly kind: 'idle'; readonly lastNo: number }
  | { readonly kind: 'greeting'; readonly lastNo: number; readonly socket: S }
  | { readonly kind: 'broadcasting'; readonly lastNo: number }
  | { readonly kind: 'closing'; readonly lastNo: number; readonly socket: S; readonly code: number; readonly reason: string }
  | { readonly kind: 'relaying'; readonly lastNo: number; readonly no: number };

export type RoomEvent<S> =
  | { readonly kind: 'accept'; readonly socket: S }
  | { readonly kind: 'message'; readonly socket: S; readonly frame: RoomFrame }
  | { readonly kind: 'closed'; readonly socket: S; readonly code: number; readonly reason: string }
  | { readonly kind: 'errored'; readonly socket: S }
  /** RPC from RealtimeService.notify (internal binding only). */
  | { readonly kind: 'notify'; readonly lastNo: number }
  /** RPC from RealtimeService.notify for a moderation delete of post `no`. */
  | { readonly kind: 'notifyDeleted'; readonly no: number };

export type RoomEffect<S> =
  | { readonly kind: 'send'; readonly socket: S; readonly signal: RoomSignal }
  | { readonly kind: 'broadcast'; readonly signal: RoomSignal }
  | { readonly kind: 'storeLastNo'; readonly lastNo: number }
  | { readonly kind: 'closeSocket'; readonly socket: S; readonly code: number; readonly reason: string };

const INTERNAL_ERROR = 1011;
const POLICY_VIOLATION = 1008;
const NORMAL_CLOSURE = 1000;

/** Only the text `ping` is the heartbeat (the same text the auto-response matches). */
export const classifyFrame = (data: string | ArrayBuffer): RoomFrame => (data === 'ping' ? 'ping' : 'other');

const onMessage = <S>(state: Extract<RoomState<S>, { kind: 'idle' }>, event: Extract<RoomEvent<S>, { kind: 'message' }>): RoomState<S> => {
  switch (event.frame) {
    case 'ping':
      return state;
    case 'other':
      return { kind: 'closing', lastNo: state.lastNo, socket: event.socket, code: POLICY_VIOLATION, reason: 'unexpected frame' };
    default: {
      const _exhaustive: never = event.frame;
      return _exhaustive;
    }
  }
};

export const restoreRoom = (storedLastNo?: number): RoomState<never> => ({ kind: 'idle', lastNo: storedLastNo ?? 0 });

/** close() rejects reserved codes (1004-1006, 1015) and out-of-range ones; fall back to a normal closure. */
export const sendableCloseCode = (code: number): number => {
  const sendable = (code >= 1001 && code <= 1003) || (code >= 1007 && code <= 1014) || (code >= 3000 && code <= 4999);
  return sendable ? code : NORMAL_CLOSURE;
};

const onIdle = <S>(state: Extract<RoomState<S>, { kind: 'idle' }>, event: RoomEvent<S>): RoomState<S> => {
  switch (event.kind) {
    case 'accept':
      return { kind: 'greeting', lastNo: state.lastNo, socket: event.socket };
    case 'message':
      return onMessage(state, event);
    case 'closed':
      return { kind: 'closing', lastNo: state.lastNo, socket: event.socket, code: sendableCloseCode(event.code), reason: event.reason };
    case 'errored':
      return { kind: 'closing', lastNo: state.lastNo, socket: event.socket, code: INTERNAL_ERROR, reason: 'error' };
    case 'notify':
      return event.lastNo > state.lastNo ? { kind: 'broadcasting', lastNo: event.lastNo } : state;
    case 'notifyDeleted':
      return { kind: 'relaying', lastNo: state.lastNo, no: event.no };
    default: {
      const _exhaustive: never = event;
      return _exhaustive;
    }
  }
};

/** A rebuilt state handles one event; every later event is a no-op. */
const onHandled = <S>(state: Exclude<RoomState<S>, { kind: 'idle' }>, event: RoomEvent<S>): RoomState<S> => {
  switch (event.kind) {
    case 'accept':
    case 'message':
    case 'closed':
    case 'errored':
    case 'notify':
    case 'notifyDeleted':
      return state;
    default: {
      const _exhaustive: never = event;
      return _exhaustive;
    }
  }
};

export const transition = <S>(state: RoomState<S>, event: RoomEvent<S>): RoomState<S> => {
  switch (state.kind) {
    case 'idle':
      return onIdle(state, event);
    case 'greeting':
    case 'broadcasting':
    case 'closing':
    case 'relaying':
      return onHandled(state, event);
    default: {
      const _exhaustive: never = state;
      return _exhaustive;
    }
  }
};

const posted = (lastNo: number): RoomSignal => ({ type: 'posted', lastNo });

export const fx = <S>(state: RoomState<S>): readonly RoomEffect<S>[] => {
  switch (state.kind) {
    case 'idle':
      return [];
    case 'greeting':
      return state.lastNo > 0 ? [{ kind: 'send', socket: state.socket, signal: posted(state.lastNo) }] : [];
    case 'broadcasting':
      return [
        { kind: 'storeLastNo', lastNo: state.lastNo },
        { kind: 'broadcast', signal: posted(state.lastNo) },
      ];
    case 'closing':
      return [{ kind: 'closeSocket', socket: state.socket, code: state.code, reason: state.reason }];
    case 'relaying':
      return [{ kind: 'broadcast', signal: { type: 'deleted', no: state.no } }];
    default: {
      const _exhaustive: never = state;
      return _exhaustive;
    }
  }
};
