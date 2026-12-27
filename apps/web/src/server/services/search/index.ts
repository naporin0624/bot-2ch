import type { StorageUnavailableError } from '@bot-2ch/domain/errors';
import { okAsync } from 'neverthrow';
import type { ResultAsync } from 'neverthrow';
import type { SearchInput, SearchPage, SearchService } from '../types';
import { searchCandidates } from './candidates';
import { withDetail } from './detail';
import { searchKeyword } from './keyword';
import type { SearchResult, SearchServiceDeps } from './keyword';

const findPage = (deps: SearchServiceDeps, input: SearchInput): SearchResult => {
  const { mode = 'keyword' } = input;
  switch (mode) {
    case 'keyword':
      return searchKeyword(deps, input);
    case 'semantic':
    case 'hybrid':
      return searchCandidates(deps, mode, input);
    default: {
      const _exhaustive: never = mode;
      return _exhaustive;
    }
  }
};

/** Read once the page is cut, so it costs one statement whatever the mode looked at. */
const withContext = (deps: SearchServiceDeps, page: SearchPage, reach: number): ResultAsync<SearchPage, StorageUnavailableError> => {
  if (page.hits.length === 0) return okAsync(page);
  return deps.search
    .neighbours(page.hits, reach)
    .map((rows) => ({ ...page, hits: page.hits.map((hit, index) => ({ ...hit, context: rows.filter((row) => row.hit === index).map(({ post }) => post) })) }));
};

export const createSearchService = (deps: SearchServiceDeps): SearchService => ({
  search: (input) => {
    const { context } = input;
    const found = findPage(deps, input).andThen((page) => withDetail(deps.search, page, input));
    return context === undefined ? found : found.andThen((page) => withContext(deps, page, context));
  },
});
