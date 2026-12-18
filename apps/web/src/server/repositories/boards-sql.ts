import type { ThreadSort } from '@bot-2ch/domain/model';
import type { ListQuery } from './ports';
import { allOf, beyond, fragment, sqlDirection } from './sql';
import type { Fragment } from './sql';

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
export const listBoardsSQL = ({ order, after, limit }: ListQuery): Fragment => {
  const column = sortColumn(order.sort);
  const direction = sqlDirection(order.direction);
  const where = allOf([fragment('deleted_at IS NULL'), after === undefined ? undefined : beyond(`${column}, slug`, order.direction, [after.at, after.id])]);
  return {
    sql: `SELECT slug, title, description, created_at AS createdAt, last_posted_at AS lastPostedAt FROM boards WHERE ${where.sql} ORDER BY ${column} ${direction}, slug ${direction} LIMIT ?`,
    binds: [...where.binds, limit],
  };
};
