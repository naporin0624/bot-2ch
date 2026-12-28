import { ThreadAlreadyOnBoardError, ThreadMovedError } from '@bot-2ch/domain/errors';
import type { BoardSlug, EpochMillis, Principal, Thread } from '@bot-2ch/domain/model';
import { errAsync, ok, okAsync, ResultAsync } from 'neverthrow';
import type { BoardRepository, ModerationRepository, ThreadMove, ThreadRepository } from '../../repositories/ports';
import { requireLiveThread } from '../thread/require-live-thread';
import type { ModerationService, MoveThreadInput, RealtimeService, RealtimeSignal } from '../types';
import { sourceSignals } from './source-signals';
import type { AdminGuard } from './write-guard';

export type MoveDeps = {
  readonly threads: Pick<ThreadRepository, 'require'>;
  readonly boards: Pick<BoardRepository, 'require'>;
  readonly moderation: Pick<ModerationRepository, 'moveThread'>;
  readonly realtime: Pick<RealtimeService, 'notify'>;
  readonly admin: AdminGuard;
  readonly now: () => EpochMillis;
  /** ctx.waitUntil: the signals go after the response; a pull mends a page's list after a lost one, and posts pass the Room again once the thread is back (specs/room.qnt). */
  readonly defer: (promise: Promise<unknown>) => void;
};

/** Why the write moved nothing, from a second read; the caller decides whether to try again. */
const refusalOf = (deps: MoveDeps, { threadID, board }: MoveThreadInput) =>
  requireLiveThread(deps, threadID)
    .andThen((thread) => (thread.board === board ? errAsync(new ThreadAlreadyOnBoardError(threadID, board)) : deps.boards.require(board)))
    .andThen(() => errAsync(new ThreadMovedError(threadID)));

/** A deleted thread must not arrive anywhere. The delete tells the thread it left and only the board it was on by then, so the other boards are told here. */
const signalsOf = (thread: Thread, { from, to }: ThreadMove, move: number): readonly RealtimeSignal[] =>
  thread.state.kind === 'deleted'
    ? [...new Set<BoardSlug>([from, to, thread.board])].map((board): RealtimeSignal => ({ kind: 'threadDeleted', board, threadID: thread.id }))
    : [{ kind: 'threadMoved', from, move, thread }, ...sourceSignals(thread)];

const send = (deps: MoveDeps, { threadID }: ThreadMove, signal: RealtimeSignal) =>
  deps.realtime.notify(signal).orElse((error) => {
    console.error(`[moderation] ${signal.kind} signal failed`, threadID, error);
    return ok(undefined);
  });

/** The signal carries the row as it is after the write. */
const announce = (deps: MoveDeps, moved: ThreadMove, move: number): Promise<void> =>
  deps.threads
    .require(moved.threadID)
    .andThen(({ thread }) => ResultAsync.combine(signalsOf(thread, moved, move).map((signal) => send(deps, moved, signal))))
    .match(
      () => undefined,
      (error) => console.error('[moderation] threadMoved signal failed', moved.threadID, error),
    );

const write = (deps: MoveDeps, admin: Principal, input: MoveThreadInput, from: BoardSlug) => {
  const moved: ThreadMove = { threadID: input.threadID, from, to: input.board, reason: input.reason };
  return deps.moderation
    .moveThread(moved, admin, deps.now())
    .andThen((move) => (move === null ? refusalOf(deps, input) : okAsync(move)))
    .map((move) => {
      deps.defer(announce(deps, moved, move));
      return { from, to: input.board };
    });
};

export const moveThread = (deps: MoveDeps, admin: Principal, input: MoveThreadInput): ReturnType<ModerationService['moveThread']> =>
  deps
    .admin(admin, 'move_thread')
    .asyncAndThen(() => requireLiveThread(deps, input.threadID))
    .andThen((thread) =>
      thread.board === input.board ? errAsync(new ThreadAlreadyOnBoardError(input.threadID, input.board)) : deps.boards.require(input.board).andThen(() => write(deps, admin, input, thread.board)),
    );
