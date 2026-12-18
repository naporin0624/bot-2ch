import { StorageUnavailableError } from '@bot-2ch/domain/errors';
import { errAsync, ok, okAsync } from 'neverthrow';
import { describe, expect, it, vi } from 'vitest';
import type { FileListing, FileStore, ListedObject } from '../../repositories/ports';
import { NOW } from '../write.fixture';
import { FILE_SWEEP_GRACE_MS } from './file-object';
import { sweepFiles } from './file-sweep';

const OLD = NOW - FILE_SWEEP_GRACE_MS;
const limits = { pageSize: 2, maxPages: 2 };
const listed = (name: string, uploadedAt = OLD): ListedObject => ({ key: `files/${name}`, uploadedAt });

/** files/ with sorted keys listed through startAfter, like R2; every key owned unless `owned` says otherwise. */
const bucket = (objects: readonly ListedObject[]) => {
  let mark: string | undefined;
  const listing = {
    list: vi.fn<FileListing['list']>((startAfter, limit) => {
      const rest = objects.filter((object) => startAfter === undefined || object.key > startAfter);
      return okAsync({ objects: rest.slice(0, limit), more: rest.length > limit });
    }),
    owned: vi.fn<FileListing['owned']>(() => okAsync(new Set<string>())),
    readMark: vi.fn<FileListing['readMark']>(() => okAsync(mark)),
    writeMark: vi.fn<FileListing['writeMark']>((next) => {
      mark = next;
      return okAsync(undefined);
    }),
  };
  const files = { delete: vi.fn<FileStore['delete']>(() => okAsync(undefined)) };
  return { listing, files, mark: () => mark };
};

describe('sweepFiles', () => {
  it('deletes unowned objects past the grace and keeps owned and young ones', async () => {
    const { listing, files } = bucket([listed('a-orphan'), listed('b-owned'), listed('c-young', NOW - 1)]);
    listing.owned.mockReturnValue(okAsync(new Set(['files/b-owned'])));

    expect(await sweepFiles(listing, files, NOW, { pageSize: 5, maxPages: 2 })).toEqual(ok(0));
    expect(listing.owned).toHaveBeenCalledWith(['files/a-orphan', 'files/b-owned', 'files/c-young']);
    expect(files.delete.mock.calls).toEqual([['files/a-orphan']]);
  });

  it('resumes after the stored mark and stores where it stopped', async () => {
    const { listing, files, mark } = bucket(['1', '2', '3', '4', '5', '6'].map((name) => listed(name)));
    await listing.writeMark('files/1');

    await sweepFiles(listing, files, NOW, limits);

    expect(listing.list.mock.calls).toEqual([
      ['files/1', 2],
      ['files/3', 2],
    ]);
    expect(files.delete.mock.calls).toEqual([['files/2'], ['files/3'], ['files/4'], ['files/5']]);
    expect(mark()).toBe('files/5');
  });

  it('reaches every orphan within a cycle of runs and then wraps', async () => {
    const { listing, files, mark } = bucket(['1', '2', '3', '4', '5'].map((name) => listed(name)));
    listing.owned.mockImplementation((keys) => okAsync(new Set(keys.filter((key) => key !== 'files/5'))));

    await sweepFiles(listing, files, NOW, limits);
    expect(files.delete).not.toHaveBeenCalled();
    await sweepFiles(listing, files, NOW, limits);

    expect(files.delete.mock.calls).toEqual([['files/5']]);
    expect(mark()).toBeUndefined();
  });

  it('keeps going past a failed delete and counts it', async () => {
    const { listing, files } = bucket([listed('a'), listed('b'), listed('c')]);
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    files.delete.mockImplementation((key) => (key === 'files/a' ? errAsync(new StorageUnavailableError()) : okAsync(undefined)));

    expect(await sweepFiles(listing, files, NOW, limits)).toEqual(ok(1));
    expect(files.delete.mock.calls).toEqual([['files/a'], ['files/b'], ['files/c']]);
    expect(error).toHaveBeenCalledWith('[sweeper] orphaned file failed', 'files/a', expect.any(StorageUnavailableError));
    error.mockRestore();
  });

  it('deletes nothing on a page whose owners cannot be read, counts it, and moves on', async () => {
    const { listing, files } = bucket([listed('a'), listed('b'), listed('c')]);
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    listing.owned.mockReturnValueOnce(errAsync(new StorageUnavailableError()));

    expect(await sweepFiles(listing, files, NOW, limits)).toEqual(ok(1));
    expect(files.delete.mock.calls).toEqual([['files/c']]);
    expect(error).toHaveBeenCalledWith('[sweeper] file owners failed', expect.any(StorageUnavailableError));
    error.mockRestore();
  });

  it('fails as a whole when the listing fails, without moving the mark', async () => {
    const { listing, files } = bucket([listed('a')]);
    listing.list.mockReturnValue(errAsync(new StorageUnavailableError()));

    expect((await sweepFiles(listing, files, NOW, limits)).isErr()).toBe(true);
    expect(listing.writeMark).not.toHaveBeenCalled();
  });
});
