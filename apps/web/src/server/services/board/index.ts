import { BoardExistsError, StorageUnavailableError } from '@bot-2ch/domain/errors';
import type { Board, EpochMillis, Page } from '@bot-2ch/domain/model';
import { errAsync, okAsync } from 'neverthrow';
import type { BoardRepository } from '../../repositories/ports';
import type { WriteGuard } from '../moderation/write-guard';
import { pageOf, readCursor } from '../page';
import type { BoardService } from '../types';

export const BOARD_PAGE_SIZE = 50;

export type BoardServiceDeps = {
  readonly boards: BoardRepository;
  readonly guard: WriteGuard;
  readonly now: () => EpochMillis;
};

const boardKey = (board: Board) => ({ at: board.createdAt, id: board.slug });

export const createBoardService = (deps: BoardServiceDeps): BoardService => ({
  list: ({ cursor }) =>
    readCursor(cursor)
      .asyncAndThen((after) => deps.boards.list(after, BOARD_PAGE_SIZE + 1))
      .map((rows): Page<Board> => pageOf(rows, BOARD_PAGE_SIZE, boardKey)),
  get: (slug) => deps.boards.require(slug),
  create: (principal, input) =>
    deps.guard(principal).andThen(() => {
      const board: Board = { slug: input.slug, title: input.title, description: input.description, createdAt: deps.now() };
      return deps.boards.insert(board, principal).andThen((outcome) => {
        if (outcome === 'inserted') return okAsync({ kind: 'created' as const, value: board });
        // The slug is taken: the error carries the board that holds it (a missing one means a race; retry).
        return deps.boards
          .requireAny(input.slug)
          .mapErr((cause) => (cause instanceof StorageUnavailableError ? cause : new StorageUnavailableError({ cause })))
          .andThen((existing) => errAsync(new BoardExistsError(existing)));
      });
    }),
});
