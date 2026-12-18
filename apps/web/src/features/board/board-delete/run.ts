import type { BoardSlug } from '@bot-2ch/domain/model';
import { ApiError } from '../../api/client';
import { createDriver } from '../../automaton/driver';
import type { Driver } from '../../automaton/driver';
import { fx, initialBoardDelete, transition } from './machine';
import type { BoardDeleteEffect, BoardDeleteEvent, BoardDeleteState, DeleteFailure } from './machine';

// The driver of machine.ts: the request, the cache and the navigation are injected, and every answer goes back
// in as an event (the automaton decides what a 404 means).

export type BoardDeleteDeps = {
  readonly deleteBoard: (board: BoardSlug, reason: string) => Promise<void>;
  /** The board list (and this board) must be read again: it is gone. */
  readonly forgetBoard: (board: BoardSlug) => void;
  readonly navigateHome: () => void;
};

const ISSUED: BoardDeleteEvent = { kind: 'issued' };

/** What a failed request means to the dialog. */
export const failureOf = (error: unknown): DeleteFailure | 'notFound' => {
  if (!(error instanceof ApiError)) return 'unavailable';
  switch (error.status) {
    case 404:
      return 'notFound';
    case 403:
      return 'forbidden';
    case 400:
      return 'invalid';
    default:
      return 'unavailable';
  }
};

/** Runs the request; its answer comes back as an event, so the promise never rejects. */
const request = async (deps: BoardDeleteDeps, effect: Extract<BoardDeleteEffect, { kind: 'deleteBoard' }>, dispatch: (event: BoardDeleteEvent) => void): Promise<void> => {
  try {
    await deps.deleteBoard(effect.board, effect.reason);
    dispatch({ kind: 'succeeded' });
  } catch (error) {
    dispatch({ kind: 'rejected', failure: failureOf(error) });
  }
};

const run = (deps: BoardDeleteDeps, effect: BoardDeleteEffect, dispatch: (event: BoardDeleteEvent) => void): void => {
  switch (effect.kind) {
    case 'deleteBoard':
      void request(deps, effect, dispatch);
      return;
    case 'forgetBoard':
      deps.forgetBoard(effect.board);
      return;
    case 'navigateHome':
      deps.navigateHome();
      return;
    default: {
      const _exhaustive: never = effect;
      return _exhaustive;
    }
  }
};

export const createBoardDelete = (board: BoardSlug, deps: BoardDeleteDeps): Driver<BoardDeleteState, BoardDeleteEvent> =>
  createDriver<BoardDeleteState, BoardDeleteEvent, BoardDeleteEffect>(initialBoardDelete(board), {
    transition,
    fx,
    issued: ISSUED,
    run: (effect, dispatch) => run(deps, effect, dispatch),
  });
