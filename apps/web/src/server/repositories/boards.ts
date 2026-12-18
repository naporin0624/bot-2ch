import { BoardNotFoundError } from '@bot-2ch/domain/errors';
import type { Board, BoardSlug, ThreadSort } from '@bot-2ch/domain/model';
import { and, eq, isNull } from 'drizzle-orm';
import { errAsync, okAsync } from 'neverthrow';
import { boards } from '../../db/schema';
import type { DB } from './d1';
import { fromStorage } from './d1';
import type { BoardRepository, ListQuery } from './ports';
import { allOf, beyond, fragment, prepare, sqlDirection } from './sql';

const columns = { slug: boards.slug, title: boards.title, description: boards.description, createdAt: boards.createdAt, lastPostedAt: boards.lastPostedAt };

type BoardRow = { readonly slug: string; readonly title: string; readonly description: string; readonly createdAt: number; readonly lastPostedAt: number };

const toBoard = (row: BoardRow): Board => ({ ...row, slug: row.slug as BoardSlug });

const sortColumn = (sort: ThreadSort): string => {
  switch (sort) {
    case 'new':
      return 'created_at';
    case 'bump':
      return 'last_posted_at';
    default: {
      const _exhaustive: never = sort;
      return _exhaustive;
    }
  }
};

/** Live boards in the order, strictly after the keyset position (boards_new_idx / boards_bump_idx). */
export const listBoardsSQL = ({ order, after, limit }: ListQuery) => {
  const column = sortColumn(order.sort);
  const direction = sqlDirection(order.direction);
  const where = allOf([fragment('deleted_at IS NULL'), after === undefined ? undefined : beyond(`${column}, slug`, order.direction, [after.at, after.id])]);
  return {
    sql: `SELECT slug, title, description, created_at AS createdAt, last_posted_at AS lastPostedAt FROM boards WHERE ${where.sql} ORDER BY ${column} ${direction}, slug ${direction} LIMIT ?`,
    binds: [...where.binds, limit],
  };
};

export const createBoardRepository = (db: DB): BoardRepository => {
  const find = (slug: BoardSlug, liveOnly: boolean) =>
    fromStorage(
      db
        .select(columns)
        .from(boards)
        .where(and(eq(boards.slug, slug), liveOnly ? isNull(boards.deletedAt) : undefined))
        .get(),
    ).andThen((row) => (row === undefined ? errAsync(new BoardNotFoundError(slug)) : okAsync(toBoard(row))));

  return {
    list: (query) => {
      const { sql, binds } = listBoardsSQL(query);
      return fromStorage(prepare(db.$client, sql, binds).all<BoardRow>()).map(({ results }) => results.map(toBoard));
    },
    require: (slug) => find(slug, true),
    requireAny: (slug) => find(slug, false),
    insert: (board, principal) =>
      fromStorage(
        db
          .insert(boards)
          .values({ ...board, createdByPrincipal: principal })
          .onConflictDoNothing()
          .returning({ slug: boards.slug })
          .all(),
      ).map((rows) => (rows.length === 1 ? 'inserted' : 'taken')),
  };
};
