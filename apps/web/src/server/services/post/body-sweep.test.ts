import { StorageUnavailableError } from '@bot-2ch/domain/errors';
import { errAsync, ok, okAsync } from 'neverthrow';
import { describe, expect, it, vi } from 'vitest';
import type { ListedObject } from '../../repositories/ports';
import { fakeBodies, NOW } from '../write.fixture';
import { BODY_SWEEP_GRACE_MS } from './body-object';
import { sweepBodies } from './body-sweep';

const OLD = NOW - BODY_SWEEP_GRACE_MS;
const limits = { pageSize: 2, maxPages: 2 };
const listed = (name: string, uploadedAt = OLD): ListedObject => ({ key: `bodies/${name}`, uploadedAt });

/** A bucket of sorted keys listed through startAfter, like R2. */
const bucket = (objects: readonly ListedObject[]) => {
  const bodies = fakeBodies();
  bodies.list.mockImplementation((startAfter, limit) => {
    const rest = objects.filter((object) => startAfter === undefined || object.key > startAfter);
    return okAsync({ objects: rest.slice(0, limit), more: rest.length > limit });
  });
  return bodies;
};

describe('sweepBodies', () => {
  it('deletes unreferenced objects past the grace and keeps the rest', async () => {
    const bodies = bucket([listed('a-orphan'), listed('b-used'), listed('c-young', NOW - 1)]);
    bodies.referenced.mockReturnValue(okAsync(new Set(['bodies/b-used'])));

    expect(await sweepBodies(bodies, NOW, { pageSize: 5, maxPages: 2 })).toEqual(ok(0));
    expect(bodies.referenced).toHaveBeenCalledWith(['bodies/a-orphan', 'bodies/b-used', 'bodies/c-young']);
    expect(bodies.delete.mock.calls).toEqual([['bodies/a-orphan']]);
  });

  it('resumes after the key where the last run stopped, and records where this one stops', async () => {
    const bodies = bucket([listed('1'), listed('2'), listed('3'), listed('4'), listed('5'), listed('6')]);
    bodies.readMark.mockReturnValue(okAsync('bodies/1'));

    await sweepBodies(bodies, NOW, limits);

    expect(bodies.list.mock.calls).toEqual([
      ['bodies/1', 2],
      ['bodies/3', 2],
    ]);
    expect(bodies.delete.mock.calls).toEqual([['bodies/2'], ['bodies/3'], ['bodies/4'], ['bodies/5']]);
    expect(bodies.writeMark).toHaveBeenCalledExactlyOnceWith('bodies/5');
  });

  it('wraps around after the last key, so the next run starts from the first again', async () => {
    const bodies = bucket([listed('1'), listed('2'), listed('3')]);
    bodies.readMark.mockReturnValue(okAsync('bodies/1'));

    await sweepBodies(bodies, NOW, limits);

    expect(bodies.list).toHaveBeenCalledOnce();
    expect(bodies.writeMark).toHaveBeenCalledExactlyOnceWith(undefined);
  });

  it('reaches an orphan behind more than a run of referenced bodies within a few runs', async () => {
    const used = Array.from({ length: 1500 }, (_, i) => listed(`u${String(i).padStart(5, '0')}`));
    const objects = [...used, listed('zz-orphan')];
    const bodies = bucket(objects);
    let mark: string | undefined;
    bodies.readMark.mockImplementation(() => okAsync(mark));
    bodies.writeMark.mockImplementation((key) => {
      mark = key;
      return okAsync(undefined);
    });
    bodies.referenced.mockImplementation((keys) => okAsync(new Set(keys.filter((key) => key !== 'bodies/zz-orphan'))));

    await sweepBodies(bodies, NOW, { pageSize: 100, maxPages: 10 });
    expect(bodies.delete).not.toHaveBeenCalled();
    await sweepBodies(bodies, NOW, { pageSize: 100, maxPages: 10 });

    expect(bodies.delete.mock.calls).toEqual([['bodies/zz-orphan']]);
    expect(mark).toBeUndefined();
  });

  it('keeps going past a failed delete and counts it', async () => {
    const bodies = bucket([listed('a'), listed('b'), listed('c')]);
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    bodies.delete.mockImplementation((key) => (key === 'bodies/a' ? errAsync(new StorageUnavailableError()) : okAsync(undefined)));

    expect(await sweepBodies(bodies, NOW, limits)).toEqual(ok(1));
    expect(bodies.delete.mock.calls).toEqual([['bodies/a'], ['bodies/b'], ['bodies/c']]);
    expect(error).toHaveBeenCalledWith('[sweeper] orphaned body failed', 'bodies/a', expect.any(StorageUnavailableError));
    error.mockRestore();
  });

  it('skips a page whose references cannot be read (deletes nothing on it) and moves on', async () => {
    const bodies = bucket([listed('a'), listed('b'), listed('c')]);
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    bodies.referenced.mockReturnValueOnce(errAsync(new StorageUnavailableError()));

    expect(await sweepBodies(bodies, NOW, limits)).toEqual(ok(1));
    expect(bodies.delete.mock.calls).toEqual([['bodies/c']]);
    expect(error).toHaveBeenCalledWith('[sweeper] body references failed', expect.any(StorageUnavailableError));
    error.mockRestore();
  });

  it('stops an empty bucket at once and clears the mark', async () => {
    const bodies = bucket([]);

    expect(await sweepBodies(bodies, NOW, limits)).toEqual(ok(0));
    expect(bodies.list).toHaveBeenCalledExactlyOnceWith(undefined, 2);
    expect(bodies.writeMark).toHaveBeenCalledExactlyOnceWith(undefined);
  });

  it('fails as a whole when the listing or the mark fails', async () => {
    const listing = bucket([]);
    listing.list.mockReturnValue(errAsync(new StorageUnavailableError()));
    expect((await sweepBodies(listing, NOW, limits)).isErr()).toBe(true);

    const marking = bucket([]);
    marking.readMark.mockReturnValue(errAsync(new StorageUnavailableError()));
    expect((await sweepBodies(marking, NOW, limits)).isErr()).toBe(true);
    expect(marking.list).not.toHaveBeenCalled();
  });
});
