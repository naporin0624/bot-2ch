import { foldBy, similarityKeyOf } from '@bot-2ch/domain/similar-posts';
import type { Folded } from '@bot-2ch/domain/similar-posts';
import type { SearchHit, SearchInput } from '../types';

type Found = { readonly hit: SearchHit };

/** Near-identical hits as one, when the search asks for it; otherwise each on its own. */
export const foldHits = <T extends Found>(found: readonly T[], { groupSimilar = false }: Pick<SearchInput, 'groupSimilar'>): readonly Folded<T>[] =>
  foldBy(found, ({ hit }) => (groupSimilar ? similarityKeyOf(hit) : undefined));

/** The first hit, naming the others. */
export const foldedHit = ({ first, others }: Folded<Found>): SearchHit => (others.length === 0 ? first.hit : { ...first.hit, similar: others.map(({ hit }) => hit.no) });
