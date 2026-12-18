import { ThreadNotFoundError } from '@bot-2ch/domain/errors';
import type { ThreadSort } from '@bot-2ch/domain/model';
import { errAsync, okAsync } from 'neverthrow';
import type { DB } from './d1';
import { fromStorage } from './d1';
import type { ThreadRepository } from './ports';
import { THREAD_COLUMNS, toThread, toThreadRecord } from './rows';
import type { ThreadRow } from './rows';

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

export const createThreadRepository = (db: DB): ThreadRepository => {
  const d1 = db.$client;
  return {
    list: (board, sort, after, limit) => {
      const column = sortColumn(sort);
      const keyset = after === undefined ? '' : `AND (t.${column} < ?3 OR (t.${column} = ?3 AND t.id < ?4))`;
      const statement = d1
        .prepare(
          `SELECT ${THREAD_COLUMNS.split(', ')
            .map((name) => `t.${name}`)
            .join(', ')} FROM threads t JOIN boards b ON b.slug = t.board_slug
           WHERE t.board_slug = ?1 AND t.deleted_at IS NULL AND b.deleted_at IS NULL ${keyset}
           ORDER BY t.${column} DESC, t.id DESC LIMIT ?2`,
        )
        .bind(...(after === undefined ? [board, limit] : [board, limit, after.at, after.id]));
      return fromStorage(statement.all<ThreadRow>()).map(({ results }) => results.map(toThread));
    },
    require: (threadID) =>
      fromStorage(d1.prepare(`SELECT ${THREAD_COLUMNS} FROM threads WHERE id = ?`).bind(threadID).first<ThreadRow>()).andThen((row) =>
        row === null ? errAsync(new ThreadNotFoundError(threadID)) : okAsync(toThreadRecord(row)),
      ),
  };
};
