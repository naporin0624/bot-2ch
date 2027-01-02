import { RealtimeUnavailableError, StorageUnavailableError } from '@bot-2ch/domain/errors';
import type { PostNo, ThreadID } from '@bot-2ch/domain/model';
import { err, errAsync, ok, okAsync } from 'neverthrow';
import { describe, expect, it, vi } from 'vitest';
import type { AttachmentRecord, FileStore } from '../../repositories/ports';
import type { RealtimeService } from '../types';
import { A1, fakeAttachments, fakeModeration, NOW, pendingAttachment, SLUG, THREAD_ID, threadRecord } from '../write.fixture';
import { dispatchAttachment, lifecycleOf, runAttachmentFx, runThreadFx, sequence } from './purge';

const setup = () => {
  const deps = {
    attachments: fakeAttachments(),
    files: { put: vi.fn<FileStore['put']>(), get: vi.fn<FileStore['get']>(), delete: vi.fn<FileStore['delete']>(() => okAsync(undefined)) },
    moderation: fakeModeration(),
    realtime: { notify: vi.fn<RealtimeService['notify']>(() => okAsync(undefined)), connect: vi.fn<RealtimeService['connect']>() },
  };
  return deps;
};

const attached: AttachmentRecord = { ...pendingAttachment(), lifecycle: { kind: 'attached', attachedAt: 1, retainUntil: null } };
const SOURCE_ID = '01JFZ8Y3X5K7M9N0P1Q2R3S4S1' as ThreadID;
const outage = new StorageUnavailableError();

describe('sequence', () => {
  it('runs steps in order and stops at the first failure', async () => {
    const seen: number[] = [];
    const step = (n: number) => {
      seen.push(n);
      return n === 2 ? errAsync(outage) : okAsync(undefined);
    };

    expect(await sequence([1, 2, 3], step)).toEqual(err(outage));
    expect(seen).toEqual([1, 2]);
  });
});

describe('dispatchAttachment', () => {
  it('saves the deleted state, deletes the object, then saves objectDeleted', async () => {
    const deps = setup();

    expect(await dispatchAttachment(deps, attached, { kind: 'delete', at: 7 }, NOW)).toEqual(ok(undefined));
    expect(deps.attachments.save.mock.calls).toEqual([
      [A1, { kind: 'deleted', deletedAt: 7, object: 'requested' }, NOW],
      [A1, { kind: 'deleted', deletedAt: 7, object: 'done' }, NOW],
    ]);
    expect(deps.files.delete.mock.calls).toEqual([
      ['files/01JFZ8Y3X5K7M9N0P1Q2R3S4A1'],
      ['files/01JFZ8Y3X5K7M9N0P1Q2R3S4A1/frames/0.jpg'],
      ['files/01JFZ8Y3X5K7M9N0P1Q2R3S4A1/frames/none'],
      ['files/01JFZ8Y3X5K7M9N0P1Q2R3S4A1/frames/making'],
    ]);
  });

  it.each([2, 3, 4])('keeps the mark requested when delete #%i (sheet, marker, claim) fails: the Cron reruns them all', async (failing) => {
    const deps = setup();
    for (const _ of Array.from({ length: failing - 1 })) deps.files.delete.mockReturnValueOnce(okAsync(undefined));
    deps.files.delete.mockReturnValueOnce(errAsync(outage));

    expect(await dispatchAttachment(deps, attached, { kind: 'delete', at: 7 }, NOW)).toEqual(err(outage));
    expect(deps.attachments.save).toHaveBeenCalledOnce();
  });

  it('runs no effect when another writer moved the row first', async () => {
    const deps = setup();
    deps.attachments.save.mockReturnValue(okAsync(false));

    await dispatchAttachment(deps, attached, { kind: 'delete', at: 7 }, NOW);

    expect(deps.files.delete).not.toHaveBeenCalled();
  });

  it('keeps the mark requested when R2 fails', async () => {
    const deps = setup();
    deps.files.delete.mockReturnValue(errAsync(outage));

    expect(await dispatchAttachment(deps, attached, { kind: 'delete', at: 7 }, NOW)).toEqual(err(outage));
    expect(deps.attachments.save).toHaveBeenCalledOnce();
  });

  it('reruns the effect of an ignored event on a requested row (the retry path)', async () => {
    const deps = setup();
    const requested: AttachmentRecord = { ...attached, lifecycle: { kind: 'swept', object: 'requested' }, attachment: undefined };

    await dispatchAttachment(deps, requested, { kind: 'sweep', now: NOW }, NOW);

    expect(deps.files.delete).toHaveBeenCalledTimes(4);
    expect(deps.attachments.save).toHaveBeenCalledExactlyOnceWith(A1, { kind: 'swept', object: 'done' }, NOW);
  });

  it('does nothing for an ignored event on a finished row', async () => {
    const deps = setup();
    const done: AttachmentRecord = { ...attached, lifecycle: { kind: 'swept', object: 'done' }, attachment: undefined };

    expect(await dispatchAttachment(deps, done, { kind: 'delete', at: 1 }, NOW)).toEqual(ok(undefined));
    expect(deps.files.delete).not.toHaveBeenCalled();
    expect(deps.attachments.save).not.toHaveBeenCalled();
  });

  it('sweeps an expired pending upload', async () => {
    const deps = setup();

    await dispatchAttachment(deps, pendingAttachment(A1, undefined, NOW), { kind: 'sweep', now: NOW }, NOW);

    expect(deps.attachments.save.mock.calls[0]?.[1]).toEqual({ kind: 'swept', object: 'requested' });
  });
});

describe('runAttachmentFx', () => {
  it('has nothing to do for a live attachment', async () => {
    const deps = setup();

    expect(await runAttachmentFx(deps, attached, attached.lifecycle, NOW)).toEqual(ok(undefined));
    expect(deps.files.delete).not.toHaveBeenCalled();
  });
});

describe('runThreadFx', () => {
  const deleted = threadRecord({ state: { kind: 'deleted', deletedAt: 5 } });

  it('signals the board room, deletes every attachment, then marks the thread purged', async () => {
    const deps = setup();
    deps.attachments.ofThread.mockReturnValue(okAsync([attached]));

    expect(await runThreadFx(deps, deleted, lifecycleOf(deleted), NOW)).toEqual(ok(undefined));
    expect(deps.realtime.notify).toHaveBeenCalledWith({ kind: 'threadDeleted', board: SLUG, threadID: THREAD_ID });
    expect(deps.attachments.ofThread).toHaveBeenCalledWith(THREAD_ID);
    expect(deps.attachments.save.mock.calls[0]?.[1]).toEqual({ kind: 'deleted', deletedAt: 5, object: 'requested' });
    expect(deps.moderation.markPurged).toHaveBeenCalledWith(THREAD_ID, NOW);
  });

  it('has the open pages of the thread it left read the post again, whose link to it is gone', async () => {
    const deps = setup();
    const branch = threadRecord({ state: { kind: 'deleted', deletedAt: 5 }, branchedFrom: { threadID: SOURCE_ID, no: 3 as PostNo, board: SLUG, title: 'source' } });

    await runThreadFx(deps, branch, lifecycleOf(branch), NOW);

    expect(deps.realtime.notify.mock.calls).toEqual([[{ kind: 'threadDeleted', board: SLUG, threadID: THREAD_ID }], [{ kind: 'postRelinked', threadID: SOURCE_ID, no: 3 }]]);
  });

  it('signals nothing more for a thread that left no other', async () => {
    const deps = setup();

    await runThreadFx(deps, deleted, lifecycleOf(deleted), NOW);

    expect(deps.realtime.notify).toHaveBeenCalledOnce();
  });

  it('goes on when the signal fails', async () => {
    const deps = setup();
    deps.realtime.notify.mockReturnValue(errAsync(new RealtimeUnavailableError()));

    expect(await runThreadFx(deps, deleted, lifecycleOf(deleted), NOW)).toEqual(ok(undefined));
    expect(deps.moderation.markPurged).toHaveBeenCalledOnce();
  });

  it('leaves the thread unpurged when an attachment cannot be deleted', async () => {
    const deps = setup();
    deps.attachments.ofThread.mockReturnValue(okAsync([attached]));
    deps.files.delete.mockReturnValue(errAsync(outage));

    expect(await runThreadFx(deps, deleted, lifecycleOf(deleted), NOW)).toEqual(err(outage));
    expect(deps.moderation.markPurged).not.toHaveBeenCalled();
  });

  it('does nothing for a purged, open or archived thread', async () => {
    const deps = setup();
    const purged = threadRecord({ state: { kind: 'deleted', deletedAt: 5 } }, 'done');

    for (const record of [purged, threadRecord(), threadRecord({ state: { kind: 'archived' } })]) {
      expect(await runThreadFx(deps, record, lifecycleOf(record), NOW)).toEqual(ok(undefined));
    }
    expect(deps.realtime.notify).not.toHaveBeenCalled();
    expect(deps.attachments.ofThread).not.toHaveBeenCalled();
  });
});

describe('lifecycleOf', () => {
  it('rebuilds the lifecycle with the purge mark', () => {
    expect(lifecycleOf(threadRecord({ postCount: 4, state: { kind: 'deleted', deletedAt: 5 } }, 'done'))).toEqual({ kind: 'deleted', lastNo: 4, deletedAt: 5, purge: 'done' });
  });
});
