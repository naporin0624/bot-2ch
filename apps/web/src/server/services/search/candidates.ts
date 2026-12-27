import { decodeCandidateCursor, encodeCandidateCursor, isKeywordCursor, MAX_CANDIDATES } from '@bot-2ch/domain/cursor';
import type { CandidateMode, CandidateRest } from '@bot-2ch/domain/cursor';
import { postOfVectorID } from '@bot-2ch/domain/embedding-text';
import type { EmbeddedPost } from '@bot-2ch/domain/embedding-text';
import type { StorageUnavailableError } from '@bot-2ch/domain/errors';
import type { SearchCursor } from '@bot-2ch/domain/model';
import { fuseRanks, similarityScore } from '@bot-2ch/domain/rank-fusion';
import type { Ranked } from '@bot-2ch/domain/rank-fusion';
import { SEARCH_PAGE } from '@bot-2ch/domain/read-params';
import type { SearchSort } from '@bot-2ch/domain/read-params';
import { okAsync, ResultAsync } from 'neverthrow';
import type { SearchFilter, SearchRow, SemanticIndex, VectorMatch } from '../../repositories/ports';
import type { SearchFallback, SearchInput, SearchPage } from '../types';
import { foldedHit, foldHits } from './fold-hits';
import { checkQuery, filterOf, findKeyword, requireBoardIfGiven, searchedFromOf, searchKeyword, toHit } from './keyword';
import type { SearchResult, SearchServiceDeps } from './keyword';

// Semantic and hybrid search. The first page asks the index once for its nearest posts and ranks them; D1 decides
// which of them may show. The rest of that list travels in the cursor, so later pages ask D1 alone.

type Storage<T> = ResultAsync<T, StorageUnavailableError>;
type Ranking = CandidateRest & { readonly rows: readonly SearchRow[] };

const keyOf = ({ threadID, no }: EmbeddedPost): string => `${threadID}:${no}`;

/** Each post by its best chunk. */
const bestByPost = (matches: readonly VectorMatch[]): ReadonlyMap<string, { readonly post: EmbeddedPost; readonly similarity: number }> =>
  new Map(
    matches
      .toSorted((a, b) => a.similarity - b.similarity)
      .flatMap(({ id, similarity }) => {
        const post = postOfVectorID(id);
        return post === undefined ? [] : [[keyOf(post), { post, similarity }] as const];
      }),
  );

const rankSemantic = (deps: SearchServiceDeps, matches: readonly VectorMatch[], filter: SearchFilter): Storage<Ranking> => {
  const best = [...bestByPost(matches).values()];
  return deps.search.candidates({ kind: 'posts', posts: best.map(({ post }) => post) }, filter).map((rows) => {
    const seqs = new Map(rows.map((row) => [keyOf(row), row.seq]));
    const found = best.flatMap(({ post, similarity }) => {
      const seq = seqs.get(keyOf(post));
      return seq === undefined ? [] : [{ seq, similarity }];
    });
    return { rest: found.toSorted((a, b) => b.similarity - a.similarity || b.seq - a.seq).map(({ seq, similarity }) => ({ seq, score: similarityScore(similarity) })), rows };
  });
};

/** The semantic list and the most relevant keyword hits, fused; a post found by both counts for both. */
const rankHybrid = (deps: SearchServiceDeps, matches: readonly VectorMatch[], query: string, filter: SearchFilter): Storage<Ranking> => {
  const { asked, found } = findKeyword(deps, query, filter, { sort: 'relevance', limit: MAX_CANDIDATES });
  return ResultAsync.combine([rankSemantic(deps, matches, filter), found]).map(([semantic, keyword]) => {
    const searchedFrom = searchedFromOf(keyword, 'relevance', asked);
    return {
      rest: fuseRanks([semantic.rest.map(({ seq }) => seq), keyword.rows.map(({ seq }) => seq)], MAX_CANDIDATES),
      rows: [...semantic.rows, ...keyword.rows],
      ...(searchedFrom > asked ? { start: searchedFrom } : {}),
    };
  });
};

const rank = (deps: SearchServiceDeps, mode: CandidateMode, matches: readonly VectorMatch[], query: string, filter: SearchFilter): Storage<Ranking> => {
  switch (mode) {
    case 'semantic':
      return rankSemantic(deps, matches, filter);
    case 'hybrid':
      return rankHybrid(deps, matches, query, filter);
    default: {
      const _exhaustive: never = mode;
      return _exhaustive;
    }
  }
};

const inOrder = (ranked: readonly Ranked[], sort: SearchSort): readonly Ranked[] => {
  switch (sort) {
    case 'relevance':
      return ranked;
    case 'new':
      return ranked.toSorted((a, b) => b.seq - a.seq);
    case 'old':
      return ranked.toSorted((a, b) => a.seq - b.seq);
    default: {
      const _exhaustive: never = sort;
      return _exhaustive;
    }
  }
};

/** A candidate without a row was deleted, or no longer passes the filters. The cursor keeps every post of the kinds not shown yet. */
const pageOf = (mode: CandidateMode, input: SearchInput, { rest, rows, start }: Ranking): SearchPage => {
  const { sort, limit = SEARCH_PAGE.default } = input;
  const bySeq = new Map(rows.map((row) => [row.seq, row]));
  const left = rest.flatMap((ranked) => {
    const row = bySeq.get(ranked.seq);
    return row === undefined ? [] : [{ ranked, hit: { ...toHit(row), score: ranked.score } }];
  });
  const page = foldHits(left, input).slice(0, limit);
  const shown = new Set(page.flatMap(({ first, others }) => [first, ...others]));
  const later = left.filter((found) => !shown.has(found)).map(({ ranked }) => ranked);
  return {
    hits: page.map(foldedHit),
    nextCursor: later.length === 0 ? null : encodeCandidateCursor(mode, sort, { rest: later, start }),
    ...(start === undefined ? {} : { searchedFrom: start }),
  };
};

const fallBack = (deps: SearchServiceDeps, input: SearchInput, fallback: SearchFallback): SearchResult => searchKeyword(deps, input).map((page) => ({ ...page, fallback }));

/** Undefined when the model or the index does not answer: the keyword search can still. */
const nearestTo = (index: SemanticIndex, query: string, filter: SearchFilter): ResultAsync<readonly VectorMatch[] | undefined, never> =>
  index
    .embed([query])
    .andThen(([vector = []]) => index.nearest(vector, filter))
    .map((matches): readonly VectorMatch[] | undefined => matches)
    .orElse((error) => {
      console.error('[search] semantic search failed, answering by keyword', error);
      return okAsync(undefined);
    });

const checked = (deps: SearchServiceDeps, input: SearchInput) => checkQuery(input.query).asyncAndThen((query) => requireBoardIfGiven(deps, input.board).map(() => query));

const firstPage = (deps: SearchServiceDeps, mode: CandidateMode, input: SearchInput): SearchResult => {
  const { index } = deps;
  if (index === undefined) return fallBack(deps, input, 'semantic_off');
  const { sort } = input;
  const filter = filterOf(input);
  return checked(deps, input).andThen((query) =>
    nearestTo(index, query, filter).andThen(
      (matches): SearchResult =>
        matches === undefined
          ? fallBack(deps, input, 'semantic_failed')
          : rank(deps, mode, matches, query, filter).map((ranking) => pageOf(mode, input, { ...ranking, rest: inOrder(ranking.rest, sort) })),
    ),
  );
};

const laterPage = (deps: SearchServiceDeps, mode: CandidateMode, input: SearchInput, cursor: SearchCursor): SearchResult => {
  const { sort } = input;
  return decodeCandidateCursor(cursor, mode, sort)
    .asyncAndThen((decoded) => checked(deps, input).map(() => decoded))
    .andThen((decoded) => deps.search.candidates({ kind: 'seqs', seqs: decoded.rest.map(({ seq }) => seq) }, filterOf(input)).map((rows) => pageOf(mode, input, { ...decoded, rows })));
};

/** A search that fell back goes on by keyword: its cursor says so. */
export const searchCandidates = (deps: SearchServiceDeps, mode: CandidateMode, input: SearchInput): SearchResult => {
  const { cursor } = input;
  if (cursor === undefined) return firstPage(deps, mode, input);
  if (isKeywordCursor(cursor)) return fallBack(deps, input, deps.index === undefined ? 'semantic_off' : 'semantic_failed');
  return laterPage(deps, mode, input, cursor);
};
