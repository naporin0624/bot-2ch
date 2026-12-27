import { cosine } from './semantic-eval';

// Stands in for Vectorize while the board is measured: every vector is compared, so nothing an approximate index would
// lose is lost here.

type Scalar = string | number | boolean;
type Metadata = Readonly<Record<string, unknown>>;
export type StoredVector = { readonly id: string; readonly values: readonly number[]; readonly metadata?: Metadata };
export type VectorFilter = Readonly<Record<string, Readonly<Record<string, Scalar | readonly Scalar[]>>>>;
export type VectorQuery = { readonly vector: readonly number[]; readonly topK: number; readonly filter?: VectorFilter };
export type VectorStore = {
  readonly upsert: (vectors: readonly StoredVector[]) => void;
  readonly remove: (ids: readonly string[]) => void;
  readonly query: (query: VectorQuery) => readonly { readonly id: string; readonly score: number }[];
  readonly size: () => number;
};

/**
 * Only what the server asks for today: how Vectorize treats a missing field under another operator has to be looked up
 * first. `$nin` keeps a vector without the field (tried on a live index on 2026-12-27; the docs do not say).
 */
const holds = (value: unknown, operator: string, wanted: Scalar | readonly Scalar[]): boolean => {
  switch (operator) {
    case '$eq':
      return value === wanted;
    case '$gte':
      return typeof value === 'number' && typeof wanted === 'number' && value >= wanted;
    case '$lt':
      return typeof value === 'number' && typeof wanted === 'number' && value < wanted;
    case '$nin':
      return Array.isArray(wanted) && !wanted.includes(value);
    default:
      throw new Error(`The stand-in for Vectorize does not know ${operator}: add it to scripts/lib/vector-store.ts as Vectorize documents it`);
  }
};

const passes = (metadata: Metadata, filter: VectorFilter): boolean =>
  Object.entries(filter).every(([field, conditions]) => Object.entries(conditions).every(([operator, wanted]) => holds(metadata[field], operator, wanted)));

export const createVectorStore = (): VectorStore => {
  const stored = new Map<string, StoredVector>();
  return {
    upsert: (vectors) => {
      for (const vector of vectors) stored.set(vector.id, vector);
    },
    remove: (ids) => {
      for (const id of ids) stored.delete(id);
    },
    query: ({ vector, topK, filter = {} }) =>
      [...stored.values()]
        .filter(({ metadata = {} }) => passes(metadata, filter))
        .map(({ id, values }) => ({ id, score: cosine(vector, values) }))
        .toSorted((a, b) => b.score - a.score)
        .slice(0, topK),
    size: () => stored.size,
  };
};
