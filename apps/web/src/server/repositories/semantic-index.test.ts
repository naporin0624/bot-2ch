import { StorageUnavailableError } from '@bot-2ch/domain/errors';
import type { BoardSlug, ThreadID, Trip } from '@bot-2ch/domain/model';
import { err, ok } from 'neverthrow';
import { describe, expect, it, vi } from 'vitest';
import { createSemanticIndex, EMBEDDING_DIMENSIONS } from './semantic-index';
import type { EmbeddingModel, VectorStore } from './semantic-index';

const vector = (value: number, length = EMBEDDING_DIMENSIONS): readonly number[] => Array.from({ length }, () => value);
const boom = new Error('boom');
const failed = err(new StorageUnavailableError({ cause: boom }));

const setup = (answer: unknown = { shape: [1, 1024], data: [vector(1)] }) => {
  const run = vi.fn<EmbeddingModel['run']>(async () => answer);
  const store = {
    upsert: vi.fn<VectorStore['upsert']>(async () => ({ mutationId: 'm' })),
    deleteByIds: vi.fn<VectorStore['deleteByIds']>(async () => ({ mutationId: 'm' })),
    query: vi.fn<VectorStore['query']>(async () => ({ matches: [{ id: 'a', score: 0.5 }] })),
  };
  return { index: createSemanticIndex({ run }, store), run, store };
};

describe('embed', () => {
  it('sends the texts in one call, cut by the model rather than refused, and answers a vector for each', async () => {
    const { index, run } = setup({ data: [vector(1), vector(2)] });

    expect(await index.embed(['a', 'b'])).toEqual(ok([vector(1), vector(2)]));
    expect(run).toHaveBeenCalledExactlyOnceWith('@cf/baai/bge-m3', { text: ['a', 'b'], truncate_inputs: true });
  });

  it.each([
    ['no object', null],
    ['a text', 'x'],
    ['an async receipt', { request_id: 'r' }],
    ['data that is no list', { data: 'x' }],
    ['a vector too few', { data: [] }],
    ['a vector too many', { data: [vector(1), vector(1)] }],
    ['a short vector', { data: [vector(1, 1023)] }],
    ['a long vector', { data: [vector(1, 1025)] }],
    ['no vector', { data: ['x'.repeat(1024)] }],
    ['a number missing', { data: [[...vector(1, 1023), null]] }],
    ['a number that is not finite', { data: [[...vector(1, 1023), Number.NaN]] }],
  ])('fails on %s instead of storing it', async (_name, answer) => {
    const result = await setup(answer).index.embed(['a']);

    expect(result._unsafeUnwrapErr()).toBeInstanceOf(StorageUnavailableError);
  });
});

describe('upsert and remove', () => {
  it('hand the vectors and ids on, and do not look at the answer', async () => {
    const { index, store } = setup();
    const item = { id: 'T:1:0', values: [1, 2], metadata: { board: 'news' as BoardSlug, thread: 'T' as ThreadID, at: 5 } };

    expect(await index.upsert([item])).toEqual(ok(undefined));
    expect(await index.remove(['T:1:0', 'T:1:1'])).toEqual(ok(undefined));
    expect(store.upsert).toHaveBeenCalledExactlyOnceWith([item]);
    expect(store.deleteByIds).toHaveBeenCalledExactlyOnceWith(['T:1:0', 'T:1:1']);
  });
});

describe('nearest', () => {
  const options = { topK: 100, returnMetadata: 'none' };

  it('asks for the 100 nearest without metadata, and without a filter when nothing narrows', async () => {
    const { index, store } = setup();

    expect(await index.nearest([1, 2], {})).toEqual(ok([{ id: 'a', similarity: 0.5 }]));
    expect(store.query.mock.calls).toStrictEqual([[[1, 2], options]]);
  });

  it.each([
    [{ board: 'news' as BoardSlug }, { board: { $eq: 'news' } }],
    [{ threadID: 'T' as ThreadID }, { thread: { $eq: 'T' } }],
    [{ trip: 'AbCdEfGh_-' as Trip }, { trip: { $eq: 'AbCdEfGh_-' } }],
    [{ excludeBoards: ['news', 'misc'] as BoardSlug[] }, { board: { $nin: ['news', 'misc'] } }],
    [{ excludeTrips: ['AbCdEfGh_-'] as Trip[] }, { trip: { $nin: ['AbCdEfGh_-'] } }],
    [
      { board: 'news' as BoardSlug, excludeTrips: ['AbCdEfGh_-'] as Trip[] },
      { board: { $eq: 'news' }, trip: { $nin: ['AbCdEfGh_-'] } },
    ],
    [{ from: 0 }, { at: { $gte: 0 } }],
    [{ to: 9 }, { at: { $lt: 9 } }],
    [{ from: 5, to: 9 }, { at: { $gte: 5, $lt: 9 } }],
  ])('narrows by %j', async (filter, narrowed) => {
    const { index, store } = setup();

    await index.nearest([1], filter);

    expect(store.query.mock.calls).toStrictEqual([[[1], { ...options, filter: narrowed }]]);
  });
});

it.each(['rejects', 'throws'])('turns a binding that %s into a storage error with its cause', async (how) => {
  const fail = () => {
    if (how === 'throws') throw boom;
    return Promise.reject(boom);
  };
  const index = createSemanticIndex({ run: fail }, { upsert: fail, deleteByIds: fail, query: fail });

  expect(await index.embed(['a'])).toEqual(failed);
  expect(await index.upsert([])).toEqual(failed);
  expect(await index.remove([])).toEqual(failed);
  expect(await index.nearest([], {})).toEqual(failed);
});
