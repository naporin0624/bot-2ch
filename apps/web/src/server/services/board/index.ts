import { BoardExistsError, BoardNotFoundError, StorageUnavailableError } from '@bot-2ch/domain/errors';
import type { Board, BoardSlug, EpochMillis, Page } from '@bot-2ch/domain/model';
import { errAsync, okAsync } from 'neverthrow';
import type { ResultAsync } from 'neverthrow';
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

/** A deleted board holds its slug but shows nothing a moderator removed: only the slug and its age. */
const redacted = (board: Board): Board => ({ slug: board.slug, title: '', description: '', createdAt: board.createdAt });

/** The board holding a taken slug: the live one, else the deleted one redacted. */
const holderOf = (boards: BoardRepository, slug: BoardSlug): ResultAsync<Board, StorageUnavailableError> =>
  boards
    .require(slug)
    .orElse((cause) => (cause instanceof BoardNotFoundError ? boards.requireAny(slug).map(redacted) : errAsync(cause)))
    .mapErr((cause) => (cause instanceof StorageUnavailableError ? cause : new StorageUnavailableError({ cause })));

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
        return holderOf(deps.boards, input.slug).andThen((existing) => errAsync(new BoardExistsError(existing)));
      });
    }),
});
