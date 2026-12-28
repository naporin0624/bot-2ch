import { fx as attachmentFx, transition as attachmentTransition } from '@bot-2ch/domain/attachment-lifecycle';
import type { AttachmentEvent, AttachmentLifecycle } from '@bot-2ch/domain/attachment-lifecycle';
import type { StorageUnavailableError } from '@bot-2ch/domain/errors';
import type { EpochMillis } from '@bot-2ch/domain/model';
import { fromThread, fx as threadFx } from '@bot-2ch/domain/thread-lifecycle';
import type { ThreadLifecycle } from '@bot-2ch/domain/thread-lifecycle';
import { frameKeys } from '@bot-2ch/domain/frame-sheet';
import { okAsync } from 'neverthrow';
import type { ResultAsync } from 'neverthrow';
import type { AttachmentRecord, AttachmentRepository, FileStore, ModerationRepository, ThreadRecord } from '../../repositories/ports';
import type { RealtimeService, RealtimeSignal } from '../types';
import { sourceSignals } from './source-signals';

// Drivers of the two marked lifecycles (thread-lifecycle purge, attachment-lifecycle object). A state reached by a
// transition is saved first (conditionally: only the writer that moved the row runs fx), then fx runs, and the
// completion event (objectDeleted / purged) is saved only after R2 confirmed it. The Cron rebuilds rows whose mark
// is still 'requested' and runs the same fx again.

export type PurgeDeps = {
  readonly attachments: AttachmentRepository;
  readonly files: Pick<FileStore, 'delete'>;
  readonly moderation: ModerationRepository;
  readonly realtime: RealtimeService;
};

type Storage<T> = ResultAsync<T, StorageUnavailableError>;

/** Runs a list of steps one after another, stopping at the first failure. */
export const sequence = <T>(items: readonly T[], step: (item: T) => Storage<void>): Storage<void> => items.reduce<Storage<void>>((acc, item) => acc.andThen(() => step(item)), okAsync(undefined));

/** fx(state) of one attachment: deleteObject (the object and its frames/ keys), then objectDeleted saved. */
export const runAttachmentFx = (deps: PurgeDeps, record: AttachmentRecord, state: AttachmentLifecycle, now: EpochMillis): Storage<void> =>
  sequence(attachmentFx(state), (effect) => {
    switch (effect.kind) {
      case 'deleteObject':
        // Every frames/ key of a video (sheet, failure marker, in-flight claim) goes with it (specs/video-frames.qnt).
        return deps.files
          .delete(record.r2Key)
          .andThen(() => deps.files.delete(frameKeys(record.r2Key).sheet))
          .andThen(() => deps.files.delete(frameKeys(record.r2Key).marker))
          .andThen(() => deps.files.delete(frameKeys(record.r2Key).making))
          .andThen(() => deps.attachments.save(record.id, attachmentTransition(state, { kind: 'objectDeleted' }), now).map(() => undefined));
      default: {
        const _exhaustive: never = effect.kind;
        return _exhaustive;
      }
    }
  });

/** One event on one attachment row. An ignored event (same state) still reruns fx, which is how retries happen. */
export const dispatchAttachment = (deps: PurgeDeps, record: AttachmentRecord, event: AttachmentEvent, now: EpochMillis): Storage<void> => {
  const next = attachmentTransition(record.lifecycle, event);
  const saved = next === record.lifecycle ? okAsync(true) : deps.attachments.save(record.id, next, now);
  return saved.andThen((moved) => (moved ? runAttachmentFx(deps, record, next, now) : okAsync(undefined)));
};

const notifyDeleted = (deps: PurgeDeps, { thread }: ThreadRecord): Storage<void> =>
  sequence<RealtimeSignal>([{ kind: 'threadDeleted', board: thread.board, threadID: thread.id }, ...sourceSignals(thread)], (signal) =>
    // Nothing waits for a signal: log a lost one and go on.
    deps.realtime.notify(signal).orElse((error) => {
      console.error(`[moderation] ${signal.kind} signal failed`, thread.id, error);
      return okAsync(undefined);
    }),
  );

/** purgeAttachments: delete every attachment of the thread, then mark the thread purged. */
const purgeAttachments = (deps: PurgeDeps, record: ThreadRecord, state: Extract<ThreadLifecycle, { kind: 'deleted' }>, now: EpochMillis): Storage<void> =>
  deps.attachments
    .ofThread(record.thread.id)
    .andThen((attachments) => sequence(attachments, (attachment) => dispatchAttachment(deps, attachment, { kind: 'delete', at: state.deletedAt }, now)))
    // `purged`: deleted{requested} → deleted{done}, saved as threads.purged_at.
    .andThen(() => deps.moderation.markPurged(record.thread.id, now));

/** fx(state) of a thread (notifyDeleted, purgeAttachments); notifyPosted is the tools' job, not moderation's. */
export const runThreadFx = (deps: PurgeDeps, record: ThreadRecord, state: ThreadLifecycle, now: EpochMillis): Storage<void> =>
  sequence(threadFx(state), (effect) => {
    switch (effect.kind) {
      case 'notifyPosted':
        return okAsync(undefined);
      case 'notifyDeleted':
        return notifyDeleted(deps, record);
      case 'purgeAttachments':
        return state.kind === 'deleted' ? purgeAttachments(deps, record, state, now) : okAsync(undefined);
      default: {
        const _exhaustive: never = effect;
        return _exhaustive;
      }
    }
  });

/** A thread row as the lifecycle sees it. */
export const lifecycleOf = (record: ThreadRecord): ThreadLifecycle => fromThread(record.thread, record.purge);
