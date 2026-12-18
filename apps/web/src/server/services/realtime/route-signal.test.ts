import type { PostNo } from '@bot-2ch/domain/model';
import { describe, expect, it } from 'vitest';
import { SLUG, THREAD_ID, thread } from '../../domain.fixture';
import type { RealtimeSignal, RoomRef } from '../types';
import { roomDeliveries, roomName } from './route-signal';
import type { RoomDelivery } from './route-signal';

describe('roomName', () => {
  it.each<{ room: RoomRef; expected: string }>([
    { room: { kind: 'thread', threadID: THREAD_ID }, expected: `thread:${THREAD_ID}` },
    { room: { kind: 'board', board: SLUG }, expected: 'board:news' },
  ])('$expected', ({ room, expected }) => {
    expect(roomName(room)).toBe(expected);
  });
});

describe('roomDeliveries (which room hears which signal)', () => {
  it.each<{ name: string; signal: RealtimeSignal; expected: readonly RoomDelivery[] }>([
    {
      name: 'posted goes to the thread room as its lastNo',
      signal: { kind: 'posted', threadID: THREAD_ID, lastNo: 7 as PostNo },
      expected: [{ room: { kind: 'thread', threadID: THREAD_ID }, call: { kind: 'posted', lastNo: 7 } }],
    },
    {
      name: 'threadCreated goes to the board room as an upsert',
      signal: { kind: 'threadCreated', thread },
      expected: [{ room: { kind: 'board', board: SLUG }, call: { kind: 'board', change: { kind: 'upsert', thread } } }],
    },
    {
      name: 'threadBumped goes to the board room as an upsert',
      signal: { kind: 'threadBumped', thread },
      expected: [{ room: { kind: 'board', board: SLUG }, call: { kind: 'board', change: { kind: 'upsert', thread } } }],
    },
    {
      name: 'threadDeleted goes to the board room as a deletion',
      signal: { kind: 'threadDeleted', board: SLUG, threadID: THREAD_ID },
      expected: [{ room: { kind: 'board', board: SLUG }, call: { kind: 'board', change: { kind: 'deleted', threadID: THREAD_ID } } }],
    },
    {
      name: 'boardDeleted goes to the board room on its own',
      signal: { kind: 'boardDeleted', board: SLUG },
      expected: [{ room: { kind: 'board', board: SLUG }, call: { kind: 'boardDeleted' } }],
    },
    {
      name: 'postDeleted goes to the thread room as a deletion',
      signal: { kind: 'postDeleted', threadID: THREAD_ID, no: 2 as PostNo },
      expected: [{ room: { kind: 'thread', threadID: THREAD_ID }, call: { kind: 'deleted', no: 2 } }],
    },
  ])('$name', ({ signal, expected }) => {
    expect(roomDeliveries(signal)).toEqual(expected);
  });
});
