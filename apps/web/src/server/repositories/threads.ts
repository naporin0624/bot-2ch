import { ThreadNotFoundError } from '@bot-2ch/domain/errors';
import { errAsync, okAsync } from 'neverthrow';
import type { DB } from './d1';
import { fromStorage, prepare } from './d1';
import type { ThreadRepository } from './ports';
import { THREAD_COLUMNS, toThread, toThreadRecord } from './rows';
import type { ThreadRow } from './rows';
import { branchedFromSQL } from './thread-branches-sql';
import { listThreadsSQL } from './threads-sql';

export const createThreadRepository = (db: DB): ThreadRepository => {
  const d1 = db.$client;
  return {
    list: (board, query) => {
      const { sql, binds } = listThreadsSQL(board, query);
      return fromStorage(prepare(d1, sql, binds).all<ThreadRow>()).map(({ results }) => results.map(toThread));
    },
    require: (threadID) =>
      fromStorage(
        d1
          .prepare(`SELECT ${THREAD_COLUMNS}, ${branchedFromSQL('threads.id')} AS branched_from FROM threads WHERE id = ?`)
          .bind(threadID)
          .first<ThreadRow>(),
      ).andThen((row) => (row === null ? errAsync(new ThreadNotFoundError(threadID)) : okAsync(toThreadRecord(row)))),
  };
};
