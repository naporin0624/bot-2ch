import { BoardExistsError, BoardNotFoundError, StorageUnavailableError } from '@bot-2ch/domain/errors';
import type { PageKey } from '@bot-2ch/domain/cursor';
import type { Board, BoardSlug, EpochMillis, Page, ThreadSort } from '@bot-2ch/domain/model';
import { BOARDS_PAGE } from '@bot-2ch/domain/read-params';
import { errAsync, okAsync } from 'neverthrow';
import type { ResultAsync } from 'neverthrow';
import type { BoardRepository } from '../../repositories/ports';
import type { WriteGuard } from '../moderation/write-guard';
import { pageOf, readCursor } from '../page';
import type { BoardService } from '../types';

export type BoardServiceDeps = {
  readonly boards: BoardRepository;
  readonly guard: WriteGuard;
  readonly now: () => EpochMillis;
};

/** The keyset position of a board under the sort. */
const boardKey =
  (sort: ThreadSort) =>
  (board: Board): PageKey => {
    switch (sort) {
      case 'new':
        return { at: board.createdAt, id: board.slug };
      case 'bump':
        return { at: board.lastPostedAt, id: board.slug };
      default: {
        const _exhaustive: never = sort;
        return _exhaustive;
      }
    }
  };

/** A deleted board holds its slug but shows nothing a moderator removed: only the slug and its age. */
const redacted = (board: Board): Board => ({ slug: board.slug, title: '', description: '', createdAt: board.createdAt, lastPostedAt: board.lastPostedAt });

/** The board holding a taken slug: the live one, else the deleted one redacted. */
const holderOf = (boards: BoardRepository, slug: BoardSlug): ResultAsync<Board, StorageUnavailableError> =>
  boards
    .require(slug)
    .orElse((cause) => (cause instanceof BoardNotFoundError ? boards.requireAny(slug).map(redacted) : errAsync(cause)))
    .mapErr((cause) => (cause instanceof StorageUnavailableError ? cause : new StorageUnavailableError({ cause })));

export const createBoardService = (deps: BoardServiceDeps): BoardService => ({
  list: ({ sort, direction, limit = BOARDS_PAGE.default, cursor }) => {
    const order = { sort, direction };
    return readCursor(cursor, order)
      .asyncAndThen((after) => deps.boards.list({ order, ...(after === undefined ? {} : { after }), limit: limit + 1 }))
      .map((rows): Page<Board> => pageOf(rows, limit, boardKey(sort), order));
  },
  get: (slug) => deps.boards.require(slug),
  create: (principal, input) =>
    deps.guard(principal).andThen(() => {
      const now = deps.now();
      const board: Board = { slug: input.slug, title: input.title, description: input.description, createdAt: now, lastPostedAt: now };
      return deps.boards.insert(board, principal).andThen((outcome) => {
        if (outcome === 'inserted') return okAsync({ kind: 'created' as const, value: board });
        // The slug is taken: the error carries the board that holds it (a missing one means a race; retry).
        return holderOf(deps.boards, input.slug).andThen((existing) => errAsync(new BoardExistsError(existing)));
      });
    }),
});
