import { BoardNotFoundError } from '@bot-2ch/domain/errors';
import type { Board, BoardSlug } from '@bot-2ch/domain/model';
import { and, desc, eq, isNull, lt, or } from 'drizzle-orm';
import { errAsync, okAsync } from 'neverthrow';
import { boards } from '../../db/schema';
import type { DB } from './d1';
import { fromStorage } from './d1';
import type { BoardRepository } from './ports';

const columns = { slug: boards.slug, title: boards.title, description: boards.description, createdAt: boards.createdAt };

type BoardRow = { readonly slug: string; readonly title: string; readonly description: string; readonly createdAt: number };

const toBoard = (row: BoardRow): Board => ({ ...row, slug: row.slug as BoardSlug });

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
    list: (after, limit) =>
      fromStorage(
        db
          .select(columns)
          .from(boards)
          .where(and(isNull(boards.deletedAt), after === undefined ? undefined : or(lt(boards.createdAt, after.at), and(eq(boards.createdAt, after.at), lt(boards.slug, after.id)))))
          .orderBy(desc(boards.createdAt), desc(boards.slug))
          .limit(limit)
          .all(),
      ).map((rows) => rows.map(toBoard)),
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
