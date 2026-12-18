import { StorageUnavailableError } from '@bot-2ch/domain/errors';
import { err, errAsync, ok, okAsync } from 'neverthrow';
import { describe, expect, it } from 'vitest';
import { fakeBodies, NOW } from '../write.fixture';
import { BODY_SWEEP_GRACE_MS } from './body-object';
import { sweepBodies } from './body-sweep';

const OLD = NOW - BODY_SWEEP_GRACE_MS;
const limits = { pageSize: 2, maxPages: 2 };
const listed = (name: string, uploadedAt: number) => ({ key: `bodies/${name}`, uploadedAt });

describe('sweepBodies', () => {
  it('deletes unreferenced objects past the grace and keeps the rest', async () => {
    const bodies = fakeBodies();
    bodies.list.mockReturnValue(
      okAsync({
        objects: [listed('orphan', OLD), listed('used', OLD), listed('young', NOW - 1)],
        cursor: undefined,
      }),
    );
    bodies.referenced.mockReturnValue(okAsync(new Set(['bodies/used'])));

    expect(await sweepBodies(bodies, NOW, limits)).toEqual(ok(undefined));
    expect(bodies.list).toHaveBeenCalledWith(undefined, 2);
    expect(bodies.referenced).toHaveBeenCalledWith(['bodies/orphan', 'bodies/used', 'bodies/young']);
    expect(bodies.delete.mock.calls).toEqual([['bodies/orphan']]);
  });

  it('follows the cursor up to maxPages', async () => {
    const bodies = fakeBodies();
    bodies.list.mockImplementation((cursor) => okAsync({ objects: [{ key: `bodies/${cursor ?? 'first'}`, uploadedAt: OLD }], cursor: `${cursor ?? ''}n` }));

    await sweepBodies(bodies, NOW, limits);

    expect(bodies.list.mock.calls).toEqual([
      [undefined, 2],
      ['n', 2],
    ]);
    expect(bodies.delete.mock.calls).toEqual([['bodies/first'], ['bodies/n']]);
  });

  it('stops after the last page', async () => {
    const bodies = fakeBodies();

    await sweepBodies(bodies, NOW, { pageSize: 5, maxPages: 9 });

    expect(bodies.list).toHaveBeenCalledOnce();
  });

  it('stops at the first failure', async () => {
    const bodies = fakeBodies();
    const outage = new StorageUnavailableError();
    bodies.list.mockReturnValue(
      okAsync({
        objects: [listed('a', OLD), listed('b', OLD)],
        cursor: 'next',
      }),
    );
    bodies.delete.mockReturnValue(errAsync(outage));

    expect(await sweepBodies(bodies, NOW, limits)).toEqual(err(outage));
    expect(bodies.delete).toHaveBeenCalledOnce();
    expect(bodies.list).toHaveBeenCalledOnce();
  });
});
