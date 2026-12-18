import { StorageUnavailableError } from '@bot-2ch/domain/errors';
import { err, errAsync, ok, okAsync } from 'neverthrow';
import { describe, expect, it, vi } from 'vitest';
import type { Mock } from 'vitest';
import { fx, runPrefixWalk, start, transition } from './prefix-walk';
import type { PrefixWalk, PrefixWalkEvent, WalkPorts } from './prefix-walk';

type Obj = { readonly key: string };
const obj = (key: string): Obj => ({ key });
const limits = { pageSize: 2, maxPages: 2 };
const failure = new StorageUnavailableError();

const reading: PrefixWalk<Obj> = { kind: 'reading', limits, failures: 0 };
const listing = (startAfter: string | undefined, page = 1, failures = 0): PrefixWalk<Obj> => ({ kind: 'listing', limits, startAfter, page, failures });
const settling = (objects: readonly Obj[], more: boolean, page = 1, startAfter: string | undefined = 'a', failures = 0): PrefixWalk<Obj> => ({
  kind: 'settling',
  limits,
  startAfter,
  page,
  failures,
  objects,
  more,
});
const marking = (mark: string | undefined, failures = 0): PrefixWalk<Obj> => ({ kind: 'marking', mark, failures });
const finished = (failures = 0): PrefixWalk<Obj> => ({ kind: 'finished', failures });
const failed: PrefixWalk<Obj> = { kind: 'failed', error: failure };

const markRead = (startAfter: string | undefined): PrefixWalkEvent<Obj> => ({ kind: 'markRead', startAfter });
const listed = (objects: readonly Obj[], more: boolean): PrefixWalkEvent<Obj> => ({ kind: 'listed', objects, more });
const settled = (failures: number): PrefixWalkEvent<Obj> => ({ kind: 'settled', failures });
const marked: PrefixWalkEvent<Obj> = { kind: 'marked' };
const storageFailed: PrefixWalkEvent<Obj> = { kind: 'storageFailed', error: failure };

describe('start', () => {
  it('reads the mark first, with no failures', () => {
    expect(start<Obj>(limits)).toEqual(reading);
  });
});

describe('transition (specs/prefix-walk.qnt)', () => {
  it.each<{ name: string; state: PrefixWalk<Obj>; event: PrefixWalkEvent<Obj>; expected: PrefixWalk<Obj> }>([
    { name: 'reading + markRead lists page 1 after the mark', state: reading, event: markRead('files/b'), expected: listing('files/b') },
    { name: 'reading + no mark lists from the first key', state: reading, event: markRead(undefined), expected: listing(undefined) },
    { name: 'listing + listed settles the page', state: listing('a', 2, 3), event: listed([obj('b')], true), expected: settling([obj('b')], true, 2, 'a', 3) },
    { name: 'settling the last page clears the mark (wrap)', state: settling([obj('b')], false, 1, 'a', 1), event: settled(2), expected: marking(undefined, 3) },
    { name: 'settling with more lists the next page after its last key', state: settling([obj('b'), obj('c')], true, 1), event: settled(0), expected: listing('c', 2) },
    { name: 'settling the page limit marks its last key', state: settling([obj('b'), obj('c')], true, 2, 'a', 1), event: settled(1), expected: marking('c', 2) },
    { name: 'an empty truncated page keeps the cursor', state: settling([], true, 2, 'a'), event: settled(0), expected: marking('a') },
    { name: 'an empty truncated page before the limit lists again from the same cursor', state: settling([], true, 1, 'a'), event: settled(0), expected: listing('a', 2) },
    { name: 'marking + marked finishes with the failures', state: marking('c', 4), event: marked, expected: finished(4) },
    { name: 'reading fails as a whole', state: reading, event: storageFailed, expected: failed },
    { name: 'listing fails as a whole', state: listing('a'), event: storageFailed, expected: failed },
    { name: 'settling fails as a whole (the page owners could not be read)', state: settling([obj('b')], true), event: storageFailed, expected: failed },
    { name: 'marking fails as a whole', state: marking('c'), event: storageFailed, expected: failed },
  ])('$name', ({ state, event, expected }) => {
    expect(transition(state, event)).toEqual(expected);
  });

  const events = [markRead('x'), listed([obj('z')], false), settled(1), marked, storageFailed];
  const ignores = (state: PrefixWalk<Obj>, accepted: readonly PrefixWalkEvent<Obj>['kind'][]) =>
    events.filter((event) => !accepted.includes(event.kind)).map((event) => ({ name: `${state.kind} ignores ${event.kind}`, state, event }));

  it.each([
    ...ignores(reading, ['markRead', 'storageFailed']),
    ...ignores(listing('a'), ['listed', 'storageFailed']),
    ...ignores(settling([obj('b')], true), ['settled', 'storageFailed']),
    ...ignores(marking('c'), ['marked', 'storageFailed']),
    ...ignores(finished(1), []),
    ...ignores(failed, []),
  ])('$name', ({ state, event }) => {
    expect(transition(state, event)).toBe(state);
  });
});

describe('fx', () => {
  it.each<{ state: PrefixWalk<Obj>; expected: ReturnType<typeof fx<Obj>> }>([
    { state: reading, expected: [{ kind: 'readMark' }] },
    { state: listing('a', 2), expected: [{ kind: 'list', startAfter: 'a', limit: 2 }] },
    { state: settling([obj('b')], true), expected: [{ kind: 'settle', objects: [obj('b')] }] },
    { state: marking('c'), expected: [{ kind: 'writeMark', mark: 'c' }] },
    { state: marking(undefined), expected: [{ kind: 'writeMark', mark: undefined }] },
    { state: finished(2), expected: [] },
    { state: failed, expected: [] },
  ])('$state.kind', ({ state, expected }) => {
    expect(fx(state)).toEqual(expected);
  });
});

/** A bucket of sorted keys listed through startAfter, like R2. */
type FakePorts = { [K in keyof WalkPorts<Obj>]: Mock<WalkPorts<Obj>[K]> };
const bucket = (keys: readonly string[], overrides: Partial<FakePorts> = {}) => {
  let mark: string | undefined;
  const ports: FakePorts = {
    readMark: vi.fn<WalkPorts<Obj>['readMark']>(() => okAsync(mark)),
    list: vi.fn<WalkPorts<Obj>['list']>((startAfter, limit) => {
      const rest = keys.filter((key) => startAfter === undefined || key > startAfter);
      return okAsync({ objects: rest.slice(0, limit).map(obj), more: rest.length > limit });
    }),
    settle: vi.fn<WalkPorts<Obj>['settle']>(() => okAsync(0)),
    writeMark: vi.fn<WalkPorts<Obj>['writeMark']>((next) => {
      mark = next;
      return okAsync(undefined);
    }),
    ...overrides,
  };
  return { ports, mark: () => mark };
};

describe('runPrefixWalk (the driver)', () => {
  it('reads the mark, lists and settles up to the page limit, then writes the last key', async () => {
    const { ports, mark } = bucket(['1', '2', '3', '4', '5']);

    expect(await runPrefixWalk(ports, limits)).toEqual(ok(0));
    expect(ports.list.mock.calls).toEqual([
      [undefined, 2],
      ['2', 2],
    ]);
    expect(ports.settle.mock.calls).toEqual([[[obj('1'), obj('2')]], [[obj('3'), obj('4')]]]);
    expect(mark()).toBe('4');
  });

  it('resumes after the mark and wraps at the end, so every key is settled within a cycle', async () => {
    const { ports, mark } = bucket(['1', '2', '3', '4', '5']);

    await runPrefixWalk(ports, limits);
    await runPrefixWalk(ports, limits);

    expect(ports.settle.mock.calls.flat(2)).toEqual(['1', '2', '3', '4', '5'].map(obj));
    expect(mark()).toBeUndefined();
  });

  it('sums the failures every page reported', async () => {
    const { ports } = bucket(['1', '2', '3'], { settle: vi.fn<WalkPorts<Obj>['settle']>((objects) => okAsync(objects.length)) });

    expect(await runPrefixWalk(ports, limits)).toEqual(ok(3));
  });

  it('fails without writing the mark when the listing fails', async () => {
    const { ports } = bucket(['1'], { list: vi.fn<WalkPorts<Obj>['list']>(() => errAsync(failure)) });

    expect(await runPrefixWalk(ports, limits)).toEqual(err(failure));
    expect(ports.writeMark).not.toHaveBeenCalled();
  });

  it('fails before listing when the mark cannot be read, and when it cannot be written', async () => {
    const unreadable = bucket(['1'], { readMark: vi.fn<WalkPorts<Obj>['readMark']>(() => errAsync(failure)) });
    expect(await runPrefixWalk(unreadable.ports, limits)).toEqual(err(failure));
    expect(unreadable.ports.list).not.toHaveBeenCalled();

    const unwritable = bucket(['1'], { writeMark: vi.fn<WalkPorts<Obj>['writeMark']>(() => errAsync(failure)) });
    expect(await runPrefixWalk(unwritable.ports, limits)).toEqual(err(failure));
  });
});
