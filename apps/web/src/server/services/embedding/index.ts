import { embeddedTextsOf, vectorIDOf, allVectorIDsOf } from '@bot-2ch/domain/embedding-text';
import type { EmbeddedPost } from '@bot-2ch/domain/embedding-text';
import type { StorageUnavailableError } from '@bot-2ch/domain/errors';
import type { EpochMillis } from '@bot-2ch/domain/model';
import { EMBED_RETRY_MS, transition } from '@bot-2ch/domain/post-embedding';
import type { PostEmbeddingEvent } from '@bot-2ch/domain/post-embedding';
import { toPlainText } from '@bot-2ch/domain/ui-spec/plain-text';
import { okAsync } from 'neverthrow';
import type { ResultAsync } from 'neverthrow';
import type { BodyStore, EmbeddableRow, EmbeddingMark, EmbeddingRepository, EmbeddingRow, PostVector, SemanticIndex } from '../../repositories/ports';
import type { EmbeddingService } from '../types';

// Keeps the vectors of the posts in step with D1 (specs/post-embedding.qnt). The order matters everywhere: the index
// first, then the mark, which only holds while the row is the one that was read.

/** Posts one cron run embeds at most; the backfill of an existing board takes several runs. */
export const EMBED_POSTS_PER_RUN = 1000;
export const REMOVE_POSTS_PER_RUN = 1000;
export const PAGE_POSTS = 100;
/** Texts per call of the model: 32 chunks of 1024 characters, each with a thread title, stay well inside its 60,000 tokens. */
export const TEXTS_PER_CALL = 32;
/** 8 ids each. */
export const REMOVE_POSTS_PER_CALL = 12;
/** Embedded after a failure to tell a post that cannot be embedded from a model that is down. */
export const PROBE_TEXT = 'ok';
export const BODY_MISSING = 'its body is missing in R2';

export type EmbeddingDeps = {
  /** Undefined when the deployment names no index: nothing is embedded. */
  readonly index: SemanticIndex | undefined;
  readonly rows: EmbeddingRepository;
  readonly bodies: BodyStore;
};

type Storage<T> = ResultAsync<T, StorageUnavailableError>;
type Work = EmbeddingDeps & { readonly index: SemanticIndex };
type Prepared = { readonly row: EmbeddableRow; readonly chunks: readonly string[] };

const eachInOrder = <T>(items: readonly T[], step: (item: T) => Storage<void>): Storage<void> => items.reduce<Storage<void>>((acc, item) => acc.andThen(() => step(item)), okAsync(undefined));

const markOf = (row: EmbeddingRow, event: PostEmbeddingEvent, after = row.after): EmbeddingMark => ({ row, next: transition(row.embedding, event), after });

/** Undefined when the body is missing in R2. */
const textOf = ({ bodies }: Work, { source }: EmbeddableRow): Storage<string | undefined> => {
  switch (source.kind) {
    case 'text':
      return okAsync(source.text);
    case 'r2':
      return bodies.find(source.key).map((body) => (body === undefined ? undefined : toPlainText(body)));
    default: {
      const _exhaustive: never = source;
      return _exhaustive;
    }
  }
};

const prepare = (work: Work, row: EmbeddableRow): Storage<Prepared | undefined> =>
  textOf(work, row).map((text) => (text === undefined ? undefined : { row, chunks: embeddedTextsOf({ title: row.title, text }) }));

const metadataOf = ({ board, threadID, trip, createdAt }: EmbeddableRow): PostVector['metadata'] => ({ board, thread: threadID, ...(trip === null ? {} : { trip }), at: createdAt });

const vectorsOf = (posts: readonly Prepared[], values: readonly (readonly number[])[]): readonly PostVector[] =>
  posts
    .flatMap(({ row, chunks }) => chunks.map((_, chunk) => ({ id: vectorIDOf(row, chunk), metadata: metadataOf(row) })))
    .flatMap((vector, index) => {
      const found = values[index];
      return found === undefined ? [] : [{ ...vector, values: found }];
    });

const embedTexts = ({ index }: Work, posts: readonly Prepared[]): Storage<readonly PostVector[]> => {
  const texts = posts.flatMap(({ chunks }) => chunks);
  return texts.length === 0 ? okAsync([]) : index.embed(texts).map((values) => vectorsOf(posts, values));
};

const store = ({ index, rows }: Work, posts: readonly Prepared[], vectors: readonly PostVector[]): Storage<void> =>
  (vectors.length === 0 ? okAsync(undefined) : index.upsert(vectors)).andThen(() => rows.mark(posts.map(({ row }) => markOf(row, { kind: 'embedded' }))));

/** The post itself is at fault: the model did not take it while it works for others, or its body is missing. */
const countFailure = ({ rows }: Work, row: EmbeddableRow, now: EpochMillis, reason: StorageUnavailableError | typeof BODY_MISSING): Storage<void> => {
  console.error('[embedding] post failed', row.threadID, row.no, reason);
  return rows.mark([markOf(row, { kind: 'failed' }, Math.max(now + EMBED_RETRY_MS, row.after + 1))]);
};

type Embedded = { readonly kind: 'vectors'; readonly vectors: readonly PostVector[] } | { readonly kind: 'refused'; readonly error: StorageUnavailableError };

/** Fails, which ends the run and counts nothing, when the model does not even take the probe. */
const embedOrProbe = (work: Work, posts: readonly Prepared[]): Storage<Embedded> =>
  embedTexts(work, posts)
    .map((vectors): Embedded => ({ kind: 'vectors', vectors }))
    .orElse((error) => work.index.embed([PROBE_TEXT]).map((): Embedded => ({ kind: 'refused', error })));

/** A refused batch is tried post by post, so that only the post at fault is counted. */
const embedBatch = (work: Work, posts: readonly Prepared[], now: EpochMillis): Storage<void> =>
  embedOrProbe(work, posts).andThen((embedded) => {
    switch (embedded.kind) {
      case 'vectors':
        return store(work, posts, embedded.vectors);
      case 'refused': {
        const [first, ...others] = posts;
        if (first !== undefined && others.length === 0) return countFailure(work, first.row, now, embedded.error);
        return eachInOrder(posts, (post) => embedBatch(work, [post], now));
      }
      default: {
        const _exhaustive: never = embedded;
        return _exhaustive;
      }
    }
  });

/** As many posts per batch as TEXTS_PER_CALL allows; one post never has more chunks than that. */
export const batchesOf = (posts: readonly Prepared[]): readonly (readonly Prepared[])[] =>
  posts.reduce<readonly (readonly Prepared[])[]>((batches, post) => {
    const last = batches.at(-1);
    const texts = (last ?? []).reduce((sum, { chunks }) => sum + chunks.length, post.chunks.length);
    return last === undefined || texts > TEXTS_PER_CALL ? [...batches, [post]] : [...batches.slice(0, -1), [...last, post]];
  }, []);

/** The rows with a text; a body missing in R2 is that post's failure. Fails, which ends the run and counts nothing, when R2 does not answer. */
const prepareAll = (work: Work, rows: readonly EmbeddableRow[], now: EpochMillis): Storage<readonly Prepared[]> =>
  rows.reduce<Storage<readonly Prepared[]>>(
    (acc, row) =>
      acc.andThen((ready) =>
        prepare(work, row)
          .orTee((error) => console.error('[embedding] body not readable, run ended', row.threadID, row.no, error))
          .andThen((post): Storage<readonly Prepared[]> => (post === undefined ? countFailure(work, row, now, BODY_MISSING).map(() => ready) : okAsync([...ready, post]))),
      ),
    okAsync([]),
  );

/** Pages of a work list until it is empty or `left` posts were taken; every post taken leaves the list. */
const drain = <T>(list: (limit: number) => Storage<readonly T[]>, take: (page: readonly T[]) => Storage<void>, left: number): Storage<void> =>
  list(PAGE_POSTS).andThen((page) => take(page).andThen(() => (page.length < PAGE_POSTS || left <= PAGE_POSTS ? okAsync(undefined) : drain(list, take, left - PAGE_POSTS))));

const groupsOf = <T>(items: readonly T[], size: number): readonly (readonly T[])[] =>
  Array.from({ length: Math.ceil(items.length / size) }, (_, group) => items.slice(group * size, (group + 1) * size));

const embedPending = (work: Work, now: EpochMillis): Storage<void> =>
  drain(
    (limit) => work.rows.listPending(now, limit),
    (page) => prepareAll(work, page, now).andThen((posts) => eachInOrder(batchesOf(posts), (batch) => embedBatch(work, batch, now))),
    EMBED_POSTS_PER_RUN,
  );

const removeDeleted = (work: Work, now: EpochMillis): Storage<void> =>
  drain(
    (limit) => work.rows.listRemoving(now, limit),
    (page) =>
      eachInOrder(groupsOf(page, REMOVE_POSTS_PER_CALL), (group) =>
        work.index.remove(group.flatMap(allVectorIDsOf)).andThen(() => work.rows.mark(group.map((row) => markOf(row, { kind: 'cleared' })))),
      ),
    REMOVE_POSTS_PER_RUN,
  );

/** Right after the write. A failure counts nothing: the row stays pending and the cron takes it, as it does one whose thread moved meanwhile. */
const embedPost = (work: Work, post: EmbeddedPost, now: EpochMillis): Storage<void> =>
  work.rows
    .findPending(post, now)
    .andThen((row) => (row === undefined ? okAsync(undefined) : prepare(work, row)))
    .andThen((prepared) => (prepared === undefined ? okAsync(undefined) : embedTexts(work, [prepared]).andThen((vectors) => store(work, [prepared], vectors))));

export const createEmbeddingService = ({ index, ...deps }: EmbeddingDeps): EmbeddingService => {
  if (index === undefined) return { embedPost: () => okAsync(undefined), embedPending: () => okAsync(undefined), removeDeleted: () => okAsync(undefined) };
  const work = { ...deps, index };
  return {
    embedPost: (post, now) => embedPost(work, post, now),
    embedPending: (now) => embedPending(work, now),
    removeDeleted: (now) => removeDeleted(work, now),
  };
};
