import { StorageUnavailableError } from '@bot-2ch/domain/errors';
import { err, ok, ResultAsync } from 'neverthrow';
import type { Result } from 'neverthrow';
import type { VectorScope, SemanticIndex } from './ports';

export const EMBEDDING_MODEL = '@cf/baai/bge-m3';
/** The index is created with this many dimensions (README). */
export const EMBEDDING_DIMENSIONS = 1024;
/** The most Vectorize returns without values or metadata; the ids say which post it is. */
export const NEAREST = 100;

/** The calls used of the two bindings: cf/config types VECTORIZE as the older VectorizeIndex, whose writes answer differently. */
export type EmbeddingModel = { run(model: typeof EMBEDDING_MODEL, input: { text: string[]; truncate_inputs: boolean }): Promise<unknown> };
export type VectorStore = {
  upsert(vectors: VectorizeVector[]): Promise<unknown>;
  deleteByIds(ids: string[]): Promise<unknown>;
  query(vector: number[], options: VectorizeQueryOptions): Promise<{ readonly matches: readonly { readonly id: string; readonly score: number }[] }>;
};

const storageError = (cause: unknown) => new StorageUnavailableError({ cause });

/** A binding can throw before it returns a promise, too. */
const guarded = <T>(call: () => Promise<T>): ResultAsync<T, StorageUnavailableError> => ResultAsync.fromThrowable(call, storageError)();

const isVector = (value: unknown): value is readonly number[] => Array.isArray(value) && value.length === EMBEDDING_DIMENSIONS && value.every((item) => Number.isFinite(item));

/** Every field of the model's typed answer is optional, so its shape is checked here. */
const vectorsOf = (answer: unknown, texts: number): Result<readonly (readonly number[])[], StorageUnavailableError> => {
  const data: unknown = typeof answer === 'object' && answer !== null && 'data' in answer ? answer.data : undefined;
  return Array.isArray(data) && data.length === texts && data.every(isVector)
    ? ok(data)
    : err(storageError(new Error(`${EMBEDDING_MODEL} did not answer ${texts} vectors of ${EMBEDDING_DIMENSIONS}`)));
};

const metadataFilterOf = ({ board, excludeBoards, threadID, trip, excludeTrips, from, to }: VectorScope): VectorizeVectorMetadataFilter => ({
  ...(excludeBoards === undefined ? {} : { board: { $nin: [...excludeBoards] } }),
  ...(excludeTrips === undefined ? {} : { trip: { $nin: [...excludeTrips] } }),
  ...(board === undefined ? {} : { board: { $eq: board } }),
  ...(threadID === undefined ? {} : { thread: { $eq: threadID } }),
  ...(trip === undefined ? {} : { trip: { $eq: trip } }),
  ...(from === undefined && to === undefined ? {} : { at: { ...(from === undefined ? {} : { $gte: from }), ...(to === undefined ? {} : { $lt: to }) } }),
});

export const createSemanticIndex = (model: EmbeddingModel, store: VectorStore): SemanticIndex => ({
  embed: (texts) => guarded(async () => model.run(EMBEDDING_MODEL, { text: [...texts], truncate_inputs: true })).andThen((answer) => vectorsOf(answer, texts.length)),
  upsert: (vectors) => guarded(async () => store.upsert(vectors.map(({ id, values, metadata }) => ({ id, values: [...values], metadata })))).map(() => undefined),
  remove: (ids) => guarded(async () => store.deleteByIds([...ids])).map(() => undefined),
  nearest: (values, filter) => {
    const narrowed = metadataFilterOf(filter);
    return guarded(async () => store.query([...values], { topK: NEAREST, returnMetadata: 'none', ...(Object.keys(narrowed).length === 0 ? {} : { filter: narrowed }) })).map(({ matches }) =>
      matches.map(({ id, score }) => ({ id, similarity: score })),
    );
  },
});
