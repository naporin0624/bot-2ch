import { StorageUnavailableError } from '@bot-2ch/domain/errors';
import type { PostNo, ThreadID, Trip } from '@bot-2ch/domain/model';
import { EMBED_RETRY_MS } from '@bot-2ch/domain/post-embedding';
import { err, errAsync, ok, okAsync } from 'neverthrow';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { EmbeddableRow, EmbeddingMark, EmbeddingRepository, EmbeddingRow, SemanticIndex } from '../../repositories/ports';
import { fakeBodies, NOW, SLUG, THREAD_ID } from '../write.fixture';
import { batchesOf, BODY_MISSING, createEmbeddingService, EMBED_POSTS_PER_RUN, PAGE_POSTS, PROBE_TEXT, REMOVE_POSTS_PER_CALL, REMOVE_POSTS_PER_RUN, TEXTS_PER_CALL } from './index';

const down = new StorageUnavailableError({ cause: new Error('down') });
const TRIP = 'AbCdEfGh_-' as Trip;

const row = (no: number, text = `post ${no}`, fields: Partial<EmbeddableRow> = {}): EmbeddableRow => ({
  threadID: THREAD_ID,
  no: no as PostNo,
  embedding: { kind: 'pending', attempts: 0 },
  after: 0,
  board: SLUG,
  title: 'T',
  trip: null,
  createdAt: NOW - no,
  source: { kind: 'text', text },
  ...fields,
});
const removing = (no: number): EmbeddingRow => ({ threadID: THREAD_ID, no: no as PostNo, embedding: { kind: 'removing' }, after: 9 });

/** Work lists that lose every row a mark was written for, as D1's do. */
const setup = (pending: readonly EmbeddableRow[] = [], deleted: readonly EmbeddingRow[] = []) => {
  let marks: readonly EmbeddingMark[] = [];
  const steps: string[] = [];
  const open = <T extends EmbeddingRow>(rows: readonly T[]): readonly T[] => rows.filter(({ no }) => !marks.some((mark) => mark.row.no === no));
  const rows = {
    findPending: vi.fn<EmbeddingRepository['findPending']>(({ no }) => okAsync(pending.find((item) => item.no === no))),
    listPending: vi.fn<EmbeddingRepository['listPending']>((_now, limit) => okAsync(open(pending).slice(0, limit))),
    listRemoving: vi.fn<EmbeddingRepository['listRemoving']>((_now, limit) => okAsync(open(deleted).slice(0, limit))),
    mark: vi.fn<EmbeddingRepository['mark']>((added) => {
      steps.push('mark');
      marks = [...marks, ...added];
      return okAsync(undefined);
    }),
  };
  const index = {
    embed: vi.fn<SemanticIndex['embed']>((texts) => {
      steps.push('embed');
      return okAsync(texts.map((text) => [text.length]));
    }),
    upsert: vi.fn<SemanticIndex['upsert']>(() => {
      steps.push('upsert');
      return okAsync(undefined);
    }),
    remove: vi.fn<SemanticIndex['remove']>(() => {
      steps.push('remove');
      return okAsync(undefined);
    }),
    nearest: vi.fn<SemanticIndex['nearest']>(() => okAsync([])),
  };
  const bodies = fakeBodies();
  return { service: createEmbeddingService({ index, rows, bodies }), index, rows, bodies, steps, marks: () => marks };
};

const poisonedBy =
  (word: string): SemanticIndex['embed'] =>
  (texts) =>
    texts.some((text) => text.includes(word)) ? errAsync(down) : okAsync(texts.map(() => [1]));

let logged: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe('embedPost', () => {
  it('embeds every chunk with what a search narrows by, then marks the row it read', async () => {
    const post = row(3, 'a'.repeat(1025), { trip: TRIP, after: 4 });
    const { service, index, rows, marks, steps } = setup([post]);

    expect(await service.embedPost({ threadID: THREAD_ID, no: post.no }, NOW)).toEqual(ok(undefined));

    expect(index.embed).toHaveBeenCalledExactlyOnceWith([`T\n${'a'.repeat(1024)}`, 'T\na']);
    const metadata = { board: SLUG, thread: THREAD_ID, trip: TRIP, at: NOW - 3 };
    expect(index.upsert).toHaveBeenCalledExactlyOnceWith([
      { id: `${THREAD_ID}:3:0`, values: [1026], metadata },
      { id: `${THREAD_ID}:3:1`, values: [3], metadata },
    ]);
    expect(rows.findPending).toHaveBeenCalledExactlyOnceWith({ threadID: THREAD_ID, no: post.no }, NOW);
    expect(marks()).toEqual([{ row: post, next: { kind: 'embedded' }, after: 4 }]);
    expect(steps).toEqual(['embed', 'upsert', 'mark']);
  });

  it('leaves the trip out of the metadata of a post without one', async () => {
    const { service, index } = setup([row(1)]);

    await service.embedPost({ threadID: THREAD_ID, no: 1 as PostNo }, NOW);

    expect(index.upsert.mock.calls[0]?.[0][0]?.metadata).toStrictEqual({ board: SLUG, thread: THREAD_ID, at: NOW - 1 });
  });

  it('does nothing for a post that is no longer to be embedded', async () => {
    const { service, index, rows } = setup();

    expect(await service.embedPost({ threadID: THREAD_ID, no: 1 as PostNo }, NOW)).toEqual(ok(undefined));
    expect(index.embed).not.toHaveBeenCalled();
    expect(rows.mark).not.toHaveBeenCalled();
  });

  it('marks a post without text and asks neither the model nor the index', async () => {
    const { service, index, marks } = setup([row(1, ' \n')]);

    await service.embedPost({ threadID: THREAD_ID, no: 1 as PostNo }, NOW);

    expect(index.embed).not.toHaveBeenCalled();
    expect(index.upsert).not.toHaveBeenCalled();
    expect(marks()).toHaveLength(1);
  });

  it('reads a body in R2 as plain text', async () => {
    const { service, index, bodies } = setup([row(1, '', { source: { kind: 'r2', key: 'bodies/x' } })]);
    bodies.find.mockReturnValue(okAsync('long body'));

    await service.embedPost({ threadID: THREAD_ID, no: 1 as PostNo }, NOW);

    expect(bodies.find).toHaveBeenCalledExactlyOnceWith('bodies/x');
    expect(index.embed).toHaveBeenCalledWith(['T\nlong body']);
  });

  it('leaves a post whose body is missing to the cron, which counts it', async () => {
    const { service, index, rows, bodies } = setup([row(1, '', { source: { kind: 'r2', key: 'bodies/gone' } })]);
    bodies.find.mockReturnValue(okAsync(undefined));

    expect(await service.embedPost({ threadID: THREAD_ID, no: 1 as PostNo }, NOW)).toEqual(ok(undefined));
    expect(index.embed).not.toHaveBeenCalled();
    expect(rows.mark).not.toHaveBeenCalled();
  });

  it.each(['embed', 'upsert'] as const)('leaves the row as it is when %s fails: the cron takes it from there', async (method) => {
    const { service, index, rows } = setup([row(1)]);
    index[method].mockImplementation(() => errAsync<never, StorageUnavailableError>(down));

    expect(await service.embedPost({ threadID: THREAD_ID, no: 1 as PostNo }, NOW)).toEqual(err(down));
    expect(rows.mark).not.toHaveBeenCalled();
    expect(index.embed).toHaveBeenCalledOnce();
  });
});

describe('batchesOf', () => {
  const prepared = (no: number, chunks: number) => ({ row: row(no), chunks: Array.from({ length: chunks }, () => 'x') });
  const nos = (batches: ReturnType<typeof batchesOf>) => batches.map((batch) => batch.map((post) => Number(post.row.no)));

  it('fills each call up to 32 texts without splitting a post', () => {
    expect(TEXTS_PER_CALL).toBe(32);
    expect(nos(batchesOf([prepared(1, 24), prepared(2, 8), prepared(3, 1), prepared(4, 8)]))).toEqual([
      [1, 2],
      [3, 4],
    ]);
    expect(nos(batchesOf([prepared(1, 25), prepared(2, 8)]))).toEqual([[1], [2]]);
    expect(batchesOf([])).toEqual([]);
  });
});

describe('embedPending', () => {
  it('embeds the due posts of a page together', async () => {
    const { service, index, rows, marks } = setup([row(1), row(2)]);

    expect(await service.embedPending(NOW)).toEqual(ok(undefined));

    expect(rows.listPending).toHaveBeenCalledExactlyOnceWith(NOW, PAGE_POSTS);
    expect(index.embed).toHaveBeenCalledExactlyOnceWith(['T\npost 1', 'T\npost 2']);
    expect(marks().map(({ row: { no }, next }) => [no, next.kind])).toEqual([
      [1, 'embedded'],
      [2, 'embedded'],
    ]);
    expect(logged).not.toHaveBeenCalled();
  });

  it('takes at most 1000 posts a run, in pages of 100', async () => {
    const { service, rows, marks } = setup(Array.from({ length: 1001 }, (_, index) => row(index + 1)));

    await service.embedPending(NOW);

    expect([EMBED_POSTS_PER_RUN, PAGE_POSTS]).toEqual([1000, 100]);
    expect(marks()).toHaveLength(1000);
    expect(rows.listPending).toHaveBeenCalledTimes(10);
  });

  it('goes on after a full page and stops at a short one', async () => {
    const { service, rows, marks } = setup(Array.from({ length: 101 }, (_, index) => row(index + 1)));

    await service.embedPending(NOW);

    expect(marks()).toHaveLength(101);
    expect(rows.listPending).toHaveBeenCalledTimes(2);
  });

  it('counts a failure only for the post at fault, and leaves it alone for a while', async () => {
    const bad = row(2, 'poison', { embedding: { kind: 'pending', attempts: 1 } });
    const { service, index, marks } = setup([row(1), bad, row(3)]);
    index.embed.mockImplementation(poisonedBy('poison'));

    expect(await service.embedPending(NOW)).toEqual(ok(undefined));

    expect(marks()).toEqual([
      { row: row(1), next: { kind: 'embedded' }, after: 0 },
      { row: bad, next: { kind: 'pending', attempts: 2 }, after: NOW + EMBED_RETRY_MS },
      { row: row(3), next: { kind: 'embedded' }, after: 0 },
    ]);
    expect(logged).toHaveBeenCalledExactlyOnceWith('[embedding] post failed', THREAD_ID, 2, down);
  });

  it('gives a post up at its fifth failure', async () => {
    const { service, index, marks } = setup([row(1, 'poison', { embedding: { kind: 'pending', attempts: 4 } })]);
    index.embed.mockImplementation(poisonedBy('poison'));

    await service.embedPending(NOW);

    expect(marks()[0]?.next).toEqual({ kind: 'abandoned' });
    expect(index.embed.mock.calls).toEqual([[['T\npoison']], [[PROBE_TEXT]]]);
    expect(PROBE_TEXT).toBe('ok');
  });

  it('never moves embed_after back', async () => {
    const later = NOW + 2 * EMBED_RETRY_MS;
    const { service, index, marks } = setup([row(1, 'poison', { after: later })]);
    index.embed.mockImplementation(poisonedBy('poison'));

    await service.embedPending(NOW);

    expect(marks()[0]?.after).toBe(later + 1);
  });

  it('ends the run and counts nothing when the model is down', async () => {
    const { service, index, rows } = setup([row(1), row(2)]);
    index.embed.mockReturnValue(errAsync(down));

    expect(await service.embedPending(NOW)).toEqual(err(down));

    expect(index.embed.mock.calls).toEqual([[['T\npost 1', 'T\npost 2']], [[PROBE_TEXT]]]);
    expect(rows.mark).not.toHaveBeenCalled();
  });

  it('ends the run and counts nothing when the index does not take the vectors', async () => {
    const { service, index, rows } = setup([row(1)]);
    index.upsert.mockReturnValue(errAsync(down));

    expect(await service.embedPending(NOW)).toEqual(err(down));
    expect(rows.mark).not.toHaveBeenCalled();
    expect(index.embed).toHaveBeenCalledOnce();
  });

  it('counts a body missing in R2 against its post and embeds the others', async () => {
    const { service, bodies, marks } = setup([row(1, '', { source: { kind: 'r2', key: 'bodies/gone' } }), row(2)]);
    bodies.find.mockReturnValue(okAsync(undefined));

    expect(await service.embedPending(NOW)).toEqual(ok(undefined));

    expect(marks().map(({ row: { no }, next }) => [no, next])).toEqual([
      [1, { kind: 'pending', attempts: 1 }],
      [2, { kind: 'embedded' }],
    ]);
    expect(logged).toHaveBeenCalledExactlyOnceWith('[embedding] post failed', THREAD_ID, 1, BODY_MISSING);
    expect(BODY_MISSING).toBe('its body is missing in R2');
  });

  it('ends the run and counts nothing when R2 does not answer', async () => {
    const lastTry = { kind: 'pending', attempts: 4 } as const;
    const { service, index, rows, bodies } = setup([row(1, '', { embedding: lastTry, source: { kind: 'r2', key: 'bodies/x' } }), row(2)]);
    bodies.find.mockReturnValue(errAsync(down));

    expect(await service.embedPending(NOW)).toEqual(err(down));

    expect(rows.mark).not.toHaveBeenCalled();
    expect(index.embed).not.toHaveBeenCalled();
    expect(logged).toHaveBeenCalledExactlyOnceWith('[embedding] body not readable, run ended', THREAD_ID, 1, down);
  });
});

describe('removeDeleted', () => {
  it('deletes all 8 ids a post can have, then marks it removed', async () => {
    const { service, index, rows, marks, steps } = setup([], [removing(7)]);

    expect(await service.removeDeleted(NOW)).toEqual(ok(undefined));

    expect(rows.listRemoving).toHaveBeenCalledExactlyOnceWith(NOW, PAGE_POSTS);
    expect(index.remove).toHaveBeenCalledExactlyOnceWith([0, 1, 2, 3, 4, 5, 6, 7].map((chunk) => `${THREAD_ID}:7:${chunk}`));
    expect(marks()).toEqual([{ row: removing(7), next: { kind: 'removed' }, after: 9 }]);
    expect(steps).toEqual(['remove', 'mark']);
  });

  it('removes 12 posts per call and at most 1000 a run', async () => {
    const { service, index, marks } = setup(
      [],
      Array.from({ length: 1001 }, (_, item) => removing(item + 1)),
    );

    await service.removeDeleted(NOW);

    expect([REMOVE_POSTS_PER_CALL, REMOVE_POSTS_PER_RUN]).toEqual([12, 1000]);
    expect(index.remove.mock.calls[0]?.[0]).toHaveLength(96);
    expect(marks()).toHaveLength(1000);
  });

  it('asks the index nothing without deleted posts', async () => {
    const { service, index } = setup();

    await service.removeDeleted(NOW);

    expect(index.remove).not.toHaveBeenCalled();
  });

  it('keeps the rest for the next run when the index fails', async () => {
    const { service, index, rows } = setup([], [removing(1)]);
    index.remove.mockReturnValue(errAsync(down));

    expect(await service.removeDeleted(NOW)).toEqual(err(down));
    expect(rows.mark).not.toHaveBeenCalled();
  });
});

it('does nothing at all without an index', async () => {
  const { rows, bodies } = setup([row(1)], [removing(2)]);
  const service = createEmbeddingService({ index: undefined, rows, bodies });

  expect(await service.embedPost({ threadID: 'T' as ThreadID, no: 1 as PostNo }, NOW)).toEqual(ok(undefined));
  expect(await service.embedPending(NOW)).toEqual(ok(undefined));
  expect(await service.removeDeleted(NOW)).toEqual(ok(undefined));
  for (const read of [rows.findPending, rows.listPending, rows.listRemoving]) expect(read).not.toHaveBeenCalled();
});
