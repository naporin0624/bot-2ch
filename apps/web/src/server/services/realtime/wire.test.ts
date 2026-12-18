import type { Thread, ThreadID } from '@bot-2ch/domain/model';
import { describe, expect, it } from 'vitest';
import { THREAD_ID, thread } from '../../domain.fixture';
import { decodeRoomMessage, encodeBoardBatch, encodeBoardDeleted, encodeRoomSignal } from './wire';

const OTHER_ID = '01JFZ8Y3X5K7M9N0P1Q2R3S4TB' as ThreadID;

describe('encodeRoomSignal', () => {
  it('sends the thread room signal as JSON', () => {
    expect(encodeRoomSignal({ type: 'posted', lastNo: 7 })).toBe('{"type":"posted","lastNo":7}');
  });
});

describe('encodeBoardBatch', () => {
  it('splits a batch into upserted rows and deleted ids', () => {
    const frame = encodeBoardBatch([
      { kind: 'upsert', thread },
      { kind: 'deleted', threadID: OTHER_ID },
    ]);

    expect(JSON.parse(frame)).toEqual({ type: 'threads', upserted: [thread], deleted: [OTHER_ID] });
  });

  it('sends empty lists for an empty batch', () => {
    expect(JSON.parse(encodeBoardBatch([]))).toEqual({ type: 'threads', upserted: [], deleted: [] });
  });
});

describe('encodeBoardDeleted', () => {
  it('says only that the board is gone', () => {
    expect(encodeBoardDeleted()).toBe('{"type":"boardDeleted"}');
  });
});

describe('decodeRoomMessage (frames from the room, parsed in the browser)', () => {
  it('reads a boardDeleted frame round trip', () => {
    expect(decodeRoomMessage(encodeBoardDeleted())).toEqual({ type: 'boardDeleted' });
  });

  it('reads a posted signal', () => {
    expect(decodeRoomMessage('{"type":"posted","lastNo":7}')).toEqual({ type: 'posted', lastNo: 7 });
  });

  it('reads a deleted signal round trip', () => {
    expect(encodeRoomSignal({ type: 'deleted', no: 3 })).toBe('{"type":"deleted","no":3}');
    expect(decodeRoomMessage('{"type":"deleted","no":3}')).toEqual({ type: 'deleted', no: 3 });
  });

  it('reads a board batch round trip', () => {
    const frame = encodeBoardBatch([
      { kind: 'upsert', thread: { ...thread, state: { kind: 'deleted', deletedAt: 5 } } },
      { kind: 'deleted', threadID: THREAD_ID },
    ]);

    expect(decodeRoomMessage(frame)).toEqual({ type: 'threads', upserted: [{ ...thread, state: { kind: 'deleted', deletedAt: 5 } }], deleted: [THREAD_ID] });
  });

  it.each<Thread['state']>([{ kind: 'open' }, { kind: 'full' }, { kind: 'archived' }, { kind: 'deleted', deletedAt: 5 }])('reads a thread in state $kind', (state) => {
    const frame = encodeBoardBatch([{ kind: 'upsert', thread: { ...thread, state } }]);

    expect(decodeRoomMessage(frame)).toEqual({ type: 'threads', upserted: [{ ...thread, state }], deleted: [] });
  });

  it.each<{ name: string; data: unknown }>([
    { name: 'not JSON', data: 'pong' },
    { name: 'binary', data: new ArrayBuffer(2) },
    { name: 'an unknown type', data: '{"type":"hello"}' },
    { name: 'an unknown thread state', data: JSON.stringify({ type: 'threads', upserted: [{ ...thread, state: { kind: 'hidden' } }], deleted: [] }) },
    { name: 'a negative lastNo', data: '{"type":"posted","lastNo":-1}' },
    { name: 'a fractional lastNo', data: '{"type":"posted","lastNo":1.5}' },
    { name: 'a deleted no of 0', data: '{"type":"deleted","no":0}' },
    { name: 'a fractional deleted no', data: '{"type":"deleted","no":1.5}' },
    { name: 'a deleted signal without its no', data: '{"type":"deleted"}' },
    { name: 'a malformed thread', data: '{"type":"threads","upserted":[{"id":"x"}],"deleted":[]}' },
    { name: 'a malformed deleted id', data: '{"type":"threads","upserted":[],"deleted":["x"]}' },
  ])('ignores $name', ({ data }) => {
    expect(decodeRoomMessage(data)).toBeUndefined();
  });
});
