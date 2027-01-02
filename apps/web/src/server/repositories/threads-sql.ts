import type { BoardSlug, ThreadSort } from '@bot-2ch/domain/model';
import { phraseOf } from './full-text-sql';
import type { ListQuery, TextMatch } from './ports';
import { THREAD_LIST_COLUMNS } from './rows';
import { allOf, beyond, fragment, sqlDirection } from './sql';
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

/** On `t`, the threads row of the statement. */
export const titleFilter = (title: TextMatch): Fragment => {
  switch (title.kind) {
    case 'fullText':
      return fragment("t.id IN (SELECT thread_id FROM threads_fts WHERE threads_fts MATCH 'title : ' || ?)", phraseOf(title.needle));
    case 'substring':
      return fragment("t.title LIKE ? ESCAPE '\\'", title.pattern);
    default: {
      const _exhaustive: never = title;
      return _exhaustive;
    }
  }
};

/** Live threads of a live board in the order, strictly after the keyset position (threads_board_*_idx). */
export const listThreadsSQL = (board: BoardSlug, { order, after, limit, title }: ListQuery & { readonly title?: TextMatch }): Fragment => {
  const column = `t.${sortColumn(order.sort)}`;
  const direction = sqlDirection(order.direction);
  const where = allOf([
    fragment('t.board_slug = ?', board),
    fragment('t.deleted_at IS NULL AND b.deleted_at IS NULL'),
    after === undefined ? undefined : beyond(`${column}, t.id`, order.direction, [after.at, after.id]),
    title === undefined ? undefined : titleFilter(title),
  ]);
  return {
    sql: `SELECT ${THREAD_LIST_COLUMNS} FROM threads t JOIN boards b ON b.slug = t.board_slug WHERE ${where.sql} ORDER BY ${column} ${direction}, t.id ${direction} LIMIT ?`,
    binds: [...where.binds, limit],
  };
};
