import { ThreadNotFoundError } from '@bot-2ch/domain/errors';
import type { BoardSlug, ThreadSort } from '@bot-2ch/domain/model';
import { errAsync, okAsync } from 'neverthrow';
import type { DB } from './d1';
import { fromStorage } from './d1';
import type { ListQuery, TextMatch, ThreadRepository } from './ports';
import { THREAD_COLUMNS, toThread, toThreadRecord } from './rows';
import type { ThreadRow } from './rows';
import { allOf, beyond, fragment, prepare, sqlDirection } from './sql';
import type { Fragment } from './sql';

const sortColumn = (sort: ThreadSort): string => {
  switch (sort) {
    case 'bump':
      return 'last_posted_at';
    case 'new':
      return 'created_at';
    default: {
      const _exhaustive: never = sort;
      return _exhaustive;
    }
  }
};

const titleFilter = (title: TextMatch): Fragment => {
  switch (title.kind) {
    case 'fullText':
      return fragment('t.id IN (SELECT thread_id FROM threads_fts WHERE threads_fts MATCH ?)', title.phrase);
    case 'substring':
      return fragment("t.title LIKE ? ESCAPE '\\'", title.pattern);
    default: {
      const _exhaustive: never = title;
      return _exhaustive;
    }
  }
};

const SELECTED = THREAD_COLUMNS.split(', ')
  .map((name) => `t.${name}`)
  .join(', ');

/** Live threads of a live board in the order, strictly after the keyset position (threads_board_*_idx). */
export const listThreadsSQL = (board: BoardSlug, { order, after, limit, title }: ListQuery & { readonly title?: TextMatch }) => {
  const column = `t.${sortColumn(order.sort)}`;
  const direction = sqlDirection(order.direction);
  const where = allOf([
    fragment('t.board_slug = ?', board),
    fragment('t.deleted_at IS NULL AND b.deleted_at IS NULL'),
    after === undefined ? undefined : beyond(`${column}, t.id`, order.direction, [after.at, after.id]),
    title === undefined ? undefined : titleFilter(title),
  ]);
  return {
    sql: `SELECT ${SELECTED} FROM threads t JOIN boards b ON b.slug = t.board_slug WHERE ${where.sql} ORDER BY ${column} ${direction}, t.id ${direction} LIMIT ?`,
    binds: [...where.binds, limit],
  };
};

export const createThreadRepository = (db: DB): ThreadRepository => {
  const d1 = db.$client;
  return {
    list: (board, query) => {
      const { sql, binds } = listThreadsSQL(board, query);
      return fromStorage(prepare(d1, sql, binds).all<ThreadRow>()).map(({ results }) => results.map(toThread));
    },
    require: (threadID) =>
      fromStorage(d1.prepare(`SELECT ${THREAD_COLUMNS} FROM threads WHERE id = ?`).bind(threadID).first<ThreadRow>()).andThen((row) =>
        row === null ? errAsync(new ThreadNotFoundError(threadID)) : okAsync(toThreadRecord(row)),
      ),
  };
};
