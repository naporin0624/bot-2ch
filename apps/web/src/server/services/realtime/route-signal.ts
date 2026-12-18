import type { RealtimeSignal, RoomRef } from '../types';
import type { BoardChange } from './board-batch';

/** The argument of RoomDO.notify: structured-clone data only, so the runtime can retry the call. */
export type RoomCall =
  | { readonly kind: 'posted'; readonly lastNo: number }
  | { readonly kind: 'deleted'; readonly no: number }
  | { readonly kind: 'board'; readonly change: BoardChange }
  | { readonly kind: 'boardDeleted' };

export type RoomDelivery = { readonly room: RoomRef; readonly call: RoomCall };

export const roomName = (room: RoomRef): string => {
  switch (room.kind) {
    case 'thread':
      return `thread:${room.threadID}`;
    case 'board':
      return `board:${room.board}`;
    default: {
      const _exhaustive: never = room;
      return _exhaustive;
    }
  }
};

/** `posted` carries no board slug, so the writer also sends `threadBumped` for the board room. */
export const roomDeliveries = (signal: RealtimeSignal): readonly RoomDelivery[] => {
  switch (signal.kind) {
    case 'posted':
      return [{ room: { kind: 'thread', threadID: signal.threadID }, call: { kind: 'posted', lastNo: signal.lastNo } }];
    case 'threadCreated':
    case 'threadBumped':
      return [{ room: { kind: 'board', board: signal.thread.board }, call: { kind: 'board', change: { kind: 'upsert', thread: signal.thread } } }];
    case 'threadDeleted':
      return [{ room: { kind: 'board', board: signal.board }, call: { kind: 'board', change: { kind: 'deleted', threadID: signal.threadID } } }];
    case 'boardDeleted':
      return [{ room: { kind: 'board', board: signal.board }, call: { kind: 'boardDeleted' } }];
    case 'postDeleted':
      return [{ room: { kind: 'thread', threadID: signal.threadID }, call: { kind: 'deleted', no: signal.no } }];
    default: {
      const _exhaustive: never = signal;
      return _exhaustive;
    }
  }
};
