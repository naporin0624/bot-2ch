import { describe, expect, it } from 'vitest';
import { classifyFrame, fx, restoreRoom, sendableCloseCode, transition } from './room';
import type { RoomEffect, RoomEvent, RoomState } from './room';

type Sock = { readonly id: number };
const sock: Sock = { id: 1 };

const idle = (lastNo = 5): RoomState<Sock> => ({ kind: 'idle', lastNo });
const greeting = (lastNo = 5): RoomState<Sock> => ({ kind: 'greeting', lastNo, socket: sock });
const broadcasting = (lastNo = 6): RoomState<Sock> => ({ kind: 'broadcasting', lastNo });
const closing = (code = 1000, reason = 'bye'): RoomState<Sock> => ({ kind: 'closing', lastNo: 5, socket: sock, code, reason });

const accept: RoomEvent<Sock> = { kind: 'accept', socket: sock };
const message: RoomEvent<Sock> = { kind: 'message', socket: sock, frame: 'other' };
const ping: RoomEvent<Sock> = { kind: 'message', socket: sock, frame: 'ping' };
const closed = (code: number, reason = 'bye'): RoomEvent<Sock> => ({ kind: 'closed', socket: sock, code, reason });
const errored: RoomEvent<Sock> = { kind: 'errored', socket: sock };
const notify = (lastNo: number): RoomEvent<Sock> => ({ kind: 'notify', lastNo });
const notifyDeleted = (no: number): RoomEvent<Sock> => ({ kind: 'notifyDeleted', no });
const relaying = (no = 3): RoomState<Sock> => ({ kind: 'relaying', lastNo: 5, no });

describe('classifyFrame (webSocketMessage data)', () => {
  it.each<{ data: string | ArrayBuffer; expected: 'ping' | 'other' }>([
    { data: 'ping', expected: 'ping' },
    { data: 'ping ', expected: 'other' },
    { data: 'PING', expected: 'other' },
    { data: '{"type":"posted","lastNo":99}', expected: 'other' },
    { data: '', expected: 'other' },
    { data: new TextEncoder().encode('ping').buffer, expected: 'other' },
  ])('$data is $expected', ({ data, expected }) => {
    expect(classifyFrame(data)).toBe(expected);
  });
});

describe('restoreRoom (rebuilt from ctx.storage after hibernation)', () => {
  it('starts from the stored lastNo', () => {
    expect(restoreRoom(7)).toEqual({ kind: 'idle', lastNo: 7 });
  });

  it('starts from 0 when nothing is stored', () => {
    expect(restoreRoom()).toEqual({ kind: 'idle', lastNo: 0 });
  });
});

describe('sendableCloseCode', () => {
  it.each<{ code: number; expected: number }>([
    { code: 1000, expected: 1000 },
    { code: 1001, expected: 1001 },
    { code: 1003, expected: 1003 },
    { code: 1004, expected: 1000 },
    { code: 1005, expected: 1000 },
    { code: 1006, expected: 1000 },
    { code: 1007, expected: 1007 },
    { code: 1014, expected: 1014 },
    { code: 1015, expected: 1000 },
    { code: 2999, expected: 1000 },
    { code: 3000, expected: 3000 },
    { code: 4999, expected: 4999 },
    { code: 5000, expected: 1000 },
    { code: 999, expected: 1000 },
  ])('$code → $expected', ({ code, expected }) => {
    expect(sendableCloseCode(code)).toBe(expected);
  });
});

describe('transition', () => {
  it.each<{ name: string; state: RoomState<Sock>; event: RoomEvent<Sock>; expected: RoomState<Sock> }>([
    { name: 'accept greets the socket with lastNo', state: idle(5), event: accept, expected: greeting(5) },
    { name: 'closed echoes the close', state: idle(5), event: closed(4001, 'gone'), expected: closing(4001, 'gone') },
    { name: 'closed with a reserved code closes normally', state: idle(5), event: closed(1006, ''), expected: closing(1000, '') },
    { name: 'errored closes with 1011', state: idle(5), event: errored, expected: closing(1011, 'error') },
    { name: 'a client frame other than ping closes with 1008', state: idle(5), event: message, expected: closing(1008, 'unexpected frame') },
    { name: 'notify with a newer lastNo broadcasts it', state: idle(5), event: notify(6), expected: broadcasting(6) },
    { name: 'a deletion is relayed whatever its no, keeping lastNo', state: idle(5), event: notifyDeleted(3), expected: relaying(3) },
    { name: 'a deletion past lastNo is relayed too (its notify may beat the posted one)', state: idle(5), event: notifyDeleted(9), expected: relaying(9) },
  ])('$name', ({ state, event, expected }) => {
    expect(transition(state, event)).toEqual(expected);
  });

  it.each<{ name: string; state: RoomState<Sock>; event: RoomEvent<Sock> }>([
    { name: 'idle ignores a ping that reached the handler', state: idle(), event: ping },
    { name: 'idle ignores a duplicate notify', state: idle(5), event: notify(5) },
    { name: 'idle ignores an older (reordered) notify', state: idle(5), event: notify(4) },
    ...[accept, message, ping, closed(1000), errored, notify(9), notifyDeleted(2)].flatMap((event) => [
      { name: `greeting ignores ${event.kind}`, state: greeting(), event },
      { name: `broadcasting ignores ${event.kind}`, state: broadcasting(), event },
      { name: `closing ignores ${event.kind}`, state: closing(), event },
      { name: `relaying ignores ${event.kind}`, state: relaying(), event },
    ]),
  ])('$name', ({ state, event }) => {
    expect(transition(state, event)).toBe(state);
  });
});

describe('fx', () => {
  it.each<{ name: string; state: RoomState<Sock>; expected: readonly RoomEffect<Sock>[] }>([
    { name: 'idle does nothing', state: idle(), expected: [] },
    { name: 'greeting sends hello lastNo', state: greeting(5), expected: [{ kind: 'send', socket: sock, signal: { type: 'posted', lastNo: 5 } }] },
    { name: 'greeting an empty room sends nothing', state: greeting(0), expected: [] },
    {
      name: 'broadcasting stores lastNo, then broadcasts',
      state: broadcasting(6),
      expected: [
        { kind: 'storeLastNo', lastNo: 6 },
        { kind: 'broadcast', signal: { type: 'posted', lastNo: 6 } },
      ],
    },
    { name: 'relaying broadcasts the deletion and stores nothing', state: relaying(3), expected: [{ kind: 'broadcast', signal: { type: 'deleted', no: 3 } }] },
    { name: 'closing closes the socket', state: closing(4001, 'gone'), expected: [{ kind: 'closeSocket', socket: sock, code: 4001, reason: 'gone' }] },
  ])('$name', ({ state, expected }) => {
    expect(fx(state)).toEqual(expected);
  });
});
