import type { searchInput } from '@bot-2ch/domain/read-params';
import { parseInstant } from '@bot-2ch/domain/ui-spec/instant';
import type { z } from 'zod';
import type { URLFilter } from '../../repositories/ports';
import type { SearchInput } from '../types';

/** The checked arguments of the search tool, or of GET /api/search with `q` as the query. */
export type SearchArguments = z.output<typeof searchInput>;

const instantOf = (time: string | undefined) => (time === undefined ? undefined : parseInstant(time));

/** `url_domain` says more than `has_url`, so it wins when both are given. */
const urlOf = (hasURL: boolean | undefined, domain: string | undefined): URLFilter | undefined => {
  if (domain !== undefined) return { kind: 'domain', domain };
  return hasURL === true ? { kind: 'any' } : undefined;
};

/** An empty list excludes nothing. */
const excludedOf = <T>(values: readonly T[] | undefined): readonly T[] | undefined => (values?.length === 0 ? undefined : values);

/** Wire names → the service's input, the same for MCP and REST. */
export const toSearchInput = ({
  thread_id: threadID,
  exclude_board: excludeBoards,
  exclude_trip: excludeTrips,
  author_name: authorName,
  from_time: from,
  to_time: to,
  has_attachment: hasAttachment,
  has_url: hasURL,
  url_domain: domain,
  ...rest
}: SearchArguments): SearchInput => ({
  ...rest,
  threadID,
  excludeBoards: excludedOf(excludeBoards),
  excludeTrips: excludedOf(excludeTrips),
  authorName,
  from: instantOf(from),
  to: instantOf(to),
  hasAttachment,
  url: urlOf(hasURL, domain),
});
