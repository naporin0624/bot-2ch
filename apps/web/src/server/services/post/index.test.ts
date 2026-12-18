import {
  AttachmentDeniedError,
  AttachmentExpiredError,
  AttachmentNotFoundError,
  BodyTooLargeError,
  PostNotFoundError,
  PrincipalBannedError,
  StorageUnavailableError,
  ThreadArchivedError,
  ThreadFullError,
  ThreadNotFoundError,
  ValidationError,
} from '@bot-2ch/domain/errors';
import { DEFAULT_READ_MAX_CHARS } from '@bot-2ch/domain/limits';
import type { IdempotencyKey, PostNo } from '@bot-2ch/domain/model';
import { err, errAsync, ok, okAsync } from 'neverthrow';
import { describe, expect, it } from 'vitest';
import type { PostRecord } from '../../repositories/ports';
import type { WriteGuard } from '../moderation/write-guard';
import { A1, ALICE, BOB, fakeWriteDeps, NOW, no, OTHER_ID, pendingAttachment, THREAD_ID, threadRecord, visibleRecord } from '../write.fixture';
import { chunkOf, createPostService } from './index';

const hmac = async () => new Uint8Array(32);
const KEY = 'k' as IdempotencyKey;

const setup = (guard: WriteGuard = () => okAsync(undefined), maxBodyBytes = 1_048_576) => {
  const world = fakeWriteDeps();
  const service = createPostService({ ...world.deps, guard, hmac, maxBodyBytes });
  return { ...world, service };
};

const input = (fields: Partial<Parameters<ReturnType<typeof createPostService>['create']>[1]> = {}) => ({ threadID: THREAD_ID, author: '名無し', body: 'hi >>1', attachmentIDs: [], ...fields });

// The fake row says 'hello' (5 characters); the answer takes the text from the request and the count from the row.
const createdPost = (n: number, text: string) => ({ kind: 'created', value: visibleRecordAsPost(n, text, 5) });
const visibleRecordAsPost = (n: number, text: string, chars = Array.from(text).length) => ({
  threadID: THREAD_ID,
  no: n,
  createdAt: NOW,
  state: { kind: 'visible', author: { name: 'a', trip: null }, body: { kind: 'full', markdown: text, chars }, attachments: [], replyTo: [] },
});

describe('post.create', () => {
  it('numbers the post with its content and answers it with the whole body', async () => {
    const { service, deps } = setup();

    expect(await service.create(ALICE, input({ idempotencyKey: KEY }))).toEqual(ok(createdPost(2, 'hi >>1')));
    expect(deps.posts.findByKey).toHaveBeenCalledWith(ALICE, KEY);
    expect(deps.posts.append).toHaveBeenCalledWith(THREAD_ID, {
      principal: ALICE,
      author: { name: '名無し', trip: null },
      body: { kind: 'inline', text: 'hi >>1' },
      bodyChars: 6,
      excerpt: 'hi >>1',
      replyTo: [1],
      mentions: [],
      attachmentIDs: [],
      now: NOW,
      idempotencyKey: KEY,
    });
    expect(deps.posts.require).toHaveBeenCalledWith(THREAD_ID, 2);
  });

  it('skips the key lookup when no key is given', async () => {
    const { service, deps } = setup();

    await service.create(ALICE, input());

    expect(deps.posts.findByKey).not.toHaveBeenCalled();
    expect(deps.attachments.lookup).not.toHaveBeenCalled();
  });

  it('answers a resend with the earlier post, without numbering', async () => {
    const { service, deps } = setup();
    deps.posts.findByKey.mockReturnValue(okAsync({ kind: 'hit', post: { threadID: THREAD_ID, no: no(5) } }));
    deps.posts.require.mockReturnValue(okAsync(visibleRecord(5, 'earlier')));

    expect(await service.create(ALICE, input({ idempotencyKey: KEY }))).toEqual(ok({ kind: 'duplicate', value: visibleRecordAsPost(5, 'earlier') }));
    expect(deps.posts.append).not.toHaveBeenCalled();
  });

  it('answers a resend that raced its first attempt (its attachments already attached by it) as the duplicate', async () => {
    const { service, deps } = setup();
    deps.posts.findByKey.mockReturnValueOnce(okAsync({ kind: 'miss' })).mockReturnValue(okAsync({ kind: 'hit', post: { threadID: THREAD_ID, no: no(5) } }));
    deps.attachments.lookup.mockReturnValue(okAsync([{ ...pendingAttachment(), lifecycle: { kind: 'attached', attachedAt: NOW } }]));
    deps.posts.require.mockReturnValue(okAsync(visibleRecord(5, 'first')));

    expect(await service.create(ALICE, input({ attachmentIDs: [A1], idempotencyKey: KEY }))).toEqual(ok({ kind: 'duplicate', value: visibleRecordAsPost(5, 'first') }));
    expect(deps.posts.append).not.toHaveBeenCalled();
  });

  it('still refuses an already-attached upload when the key is not taken, or when there is no key', async () => {
    const { service, deps } = setup();
    deps.attachments.lookup.mockReturnValue(okAsync([{ ...pendingAttachment(), lifecycle: { kind: 'attached', attachedAt: NOW } }]));

    expect(await service.create(ALICE, input({ attachmentIDs: [A1], idempotencyKey: KEY }))).toEqual(err(new AttachmentDeniedError('already-attached')));
    expect(deps.posts.findByKey).toHaveBeenCalledTimes(2);
    expect(await service.create(ALICE, input({ attachmentIDs: [A1] }))).toEqual(err(new AttachmentDeniedError('already-attached')));
    expect(deps.posts.findByKey).toHaveBeenCalledTimes(2);
  });

  it('does not look the key up again for other attachment errors', async () => {
    const { service, deps } = setup();
    deps.attachments.lookup.mockReturnValue(okAsync([]));

    expect(await service.create(ALICE, input({ attachmentIDs: [A1], idempotencyKey: KEY }))).toEqual(err(new AttachmentNotFoundError(A1)));
    expect(deps.posts.findByKey).toHaveBeenCalledTimes(1);
  });

  it('answers a resend even when the thread filled since (the key wins over the cap)', async () => {
    const { service, deps } = setup();
    deps.threads.require.mockReturnValue(okAsync(threadRecord({ postCount: 1000, state: { kind: 'full' } })));
    deps.posts.findByKey.mockReturnValue(okAsync({ kind: 'hit', post: { threadID: THREAD_ID, no: no(1000) } }));

    expect((await service.create(ALICE, input({ idempotencyKey: KEY }))).map((outcome) => outcome.kind)).toEqual(ok('duplicate'));
  });

  it('refuses a key already used in another thread', async () => {
    const { service, deps } = setup();
    deps.posts.findByKey.mockReturnValue(okAsync({ kind: 'hit', post: { threadID: OTHER_ID, no: no(1) } }));

    expect((await service.create(ALICE, input({ idempotencyKey: KEY })))._unsafeUnwrapErr()).toBeInstanceOf(ValidationError);
  });

  it.each([
    [{ postCount: 1000, state: { kind: 'full' } }, new ThreadFullError(THREAD_ID)],
    [{ state: { kind: 'archived' } }, new ThreadArchivedError(THREAD_ID)],
    [{ state: { kind: 'deleted', deletedAt: 1 } }, new ThreadNotFoundError(THREAD_ID)],
  ] as const)('refuses a thread in %j', async (fields, error) => {
    const { service, deps } = setup();
    deps.threads.require.mockReturnValue(okAsync(threadRecord(fields)));

    expect(await service.create(ALICE, input())).toEqual(err(error));
    expect(deps.posts.append).not.toHaveBeenCalled();
  });

  it('refuses a missing thread', async () => {
    const { service } = setup();

    expect(await service.create(ALICE, input({ threadID: OTHER_ID }))).toEqual(err(new ThreadNotFoundError(OTHER_ID)));
  });

  it('decides again after an empty bump: the thread filled meanwhile', async () => {
    const { service, deps } = setup();
    deps.posts.append.mockReturnValue(okAsync({ kind: 'notBumped' }));
    deps.threads.require.mockReturnValueOnce(okAsync(threadRecord())).mockReturnValueOnce(okAsync(threadRecord({ postCount: 1000, state: { kind: 'full' } })));

    expect(await service.create(ALICE, input())).toEqual(err(new ThreadFullError(THREAD_ID)));
    expect(deps.posts.append).toHaveBeenCalledOnce();
  });

  it('gives up with a retryable error when the second decision still says number', async () => {
    const { service, deps } = setup();
    deps.posts.append.mockReturnValue(okAsync({ kind: 'notBumped' }));

    const error = (await service.create(ALICE, input()))._unsafeUnwrapErr();
    expect(error).toBeInstanceOf(StorageUnavailableError);
    expect(error.retryable).toBe(true);
    expect(error.cause).toEqual(new Error('write conflicted twice; retry'));
    expect(deps.posts.append).toHaveBeenCalledOnce();
  });

  it('answers duplicate when another request took the key during the batch', async () => {
    const { service, deps } = setup();
    deps.posts.append.mockReturnValue(okAsync({ kind: 'keyTaken' }));
    deps.posts.findByKey.mockReturnValueOnce(okAsync({ kind: 'miss' })).mockReturnValueOnce(okAsync({ kind: 'hit', post: { threadID: THREAD_ID, no: no(3) } }));

    expect((await service.create(ALICE, input({ idempotencyKey: KEY }))).map((outcome) => [outcome.kind, outcome.value.no])).toEqual(ok(['duplicate', 3]));
  });

  it('checks the attachments before writing', async () => {
    const { service, deps } = setup();
    deps.attachments.lookup.mockReturnValue(okAsync([pendingAttachment(A1, BOB)]));

    expect(await service.create(ALICE, input({ attachmentIDs: [A1] }))).toEqual(err(new AttachmentNotFoundError(A1)));
    expect(deps.attachments.lookup).toHaveBeenCalledWith([A1]);
    expect(deps.posts.append).not.toHaveBeenCalled();
  });

  it('passes attachable uploads to the batch', async () => {
    const { service, deps } = setup();

    await service.create(ALICE, input({ attachmentIDs: [A1] }));

    expect(deps.posts.append.mock.calls[0]?.[1].attachmentIDs).toEqual([A1]);
  });

  it('explains a rolled-back attachment from the rows as they are now', async () => {
    const { service, deps } = setup();
    deps.posts.append.mockReturnValue(okAsync({ kind: 'attachmentRejected' }));
    deps.attachments.lookup.mockReturnValueOnce(okAsync([pendingAttachment()])).mockReturnValueOnce(okAsync([pendingAttachment(A1, ALICE, NOW)]));

    expect(await service.create(ALICE, input({ attachmentIDs: [A1] }))).toEqual(err(new AttachmentExpiredError(A1)));
  });

  it('asks to retry when a rolled-back attachment looks attachable again', async () => {
    const { service, deps } = setup();
    deps.posts.append.mockReturnValue(okAsync({ kind: 'attachmentRejected' }));

    const error = (await service.create(ALICE, input({ attachmentIDs: [A1] })))._unsafeUnwrapErr();
    expect(error).toBeInstanceOf(StorageUnavailableError);
    expect(error.cause).toEqual(new Error('attachments changed during the write'));
  });

  describe('long bodies', () => {
    const long = 'x'.repeat(65 * 1024);

    it('puts the body in R2 before the batch and keeps it when the post commits', async () => {
      const { service, deps, deferred } = setup();

      const result = await service.create(ALICE, input({ body: long }));

      expect(deps.bodies.put).toHaveBeenCalledWith('bodies/ID1', long);
      expect(deps.posts.append.mock.calls[0]?.[1].body).toEqual({ kind: 'r2', key: 'bodies/ID1' });
      expect(result).toEqual(ok(createdPost(2, long)));
      expect(deps.bodies.get).not.toHaveBeenCalled();
      expect(deferred()).toEqual([]);
    });

    it('deletes the staged body after the response when the write ends otherwise', async () => {
      const { service, deps, deferred } = setup();
      deps.posts.append.mockReturnValue(okAsync({ kind: 'keyTaken' }));
      deps.posts.findByKey.mockReturnValueOnce(okAsync({ kind: 'miss' })).mockReturnValueOnce(okAsync({ kind: 'hit', post: { threadID: THREAD_ID, no: no(3) } }));

      await service.create(ALICE, input({ body: long, idempotencyKey: KEY }));
      await Promise.allSettled(deferred());

      expect(deferred()).toHaveLength(1);
      expect(deps.bodies.delete).toHaveBeenCalledWith('bodies/ID1');
    });

    it('leaves the body to the Cron when the batch itself fails (it may have committed)', async () => {
      const { service, deps, deferred } = setup();
      const outage = new StorageUnavailableError();
      deps.posts.append.mockReturnValue(errAsync(outage));

      expect(await service.create(ALICE, input({ body: long }))).toEqual(err(outage));
      expect(deferred()).toEqual([]);
      expect(deps.bodies.delete).not.toHaveBeenCalled();
    });

    it('keeps the body of a committed post even when reading it back fails', async () => {
      const { service, deps, deferred } = setup();
      const outage = new StorageUnavailableError();
      deps.posts.require.mockReturnValue(errAsync(outage));

      expect(await service.create(ALICE, input({ body: long }))).toEqual(err(outage));
      expect(deferred()).toEqual([]);
    });

    it('survives a failed compensating delete', async () => {
      const { service, deps, deferred } = setup();
      deps.posts.append.mockReturnValue(okAsync({ kind: 'notBumped' }));
      deps.threads.require.mockReturnValueOnce(okAsync(threadRecord())).mockReturnValueOnce(okAsync(threadRecord({ state: { kind: 'archived' } })));
      deps.bodies.delete.mockReturnValue(errAsync(new StorageUnavailableError()));

      expect(await service.create(ALICE, input({ body: long }))).toEqual(err(new ThreadArchivedError(THREAD_ID)));
      expect((await Promise.allSettled(deferred())).map((outcome) => outcome.status)).toEqual(['fulfilled']);
      expect(deps.bodies.delete).toHaveBeenCalledWith('bodies/ID1');
    });

    it('never stages or deletes an inline body', async () => {
      const { service, deps, deferred } = setup();
      deps.posts.append.mockReturnValue(okAsync({ kind: 'notBumped' }));
      deps.threads.require.mockReturnValueOnce(okAsync(threadRecord())).mockReturnValueOnce(okAsync(threadRecord({ state: { kind: 'archived' } })));

      await service.create(ALICE, input());

      expect(deps.bodies.delete).not.toHaveBeenCalled();

      expect(deps.bodies.put).not.toHaveBeenCalled();
      expect(deferred()).toEqual([]);
    });
  });

  it('stops at the write guard and at an oversized body', async () => {
    const banned = new PrincipalBannedError(ALICE);

    expect(await setup(() => errAsync(banned)).service.create(ALICE, input())).toEqual(err(banned));
    expect(await setup(undefined, 3).service.create(ALICE, input())).toEqual(err(new BodyTooLargeError(6, 3)));
  });

  it('reads back a resent post whose body lives in R2', async () => {
    const { service, deps } = setup();
    const record: PostRecord = {
      ...visibleRecord(4),
      state: { ...(visibleRecord(4).state as Extract<PostRecord['state'], { kind: 'visible' }>), body: { kind: 'r2', key: 'bodies/z' }, bodyChars: 7 },
    };
    deps.posts.findByKey.mockReturnValue(okAsync({ kind: 'hit', post: { threadID: THREAD_ID, no: no(4) } }));
    deps.posts.require.mockReturnValue(okAsync(record));

    expect(await service.create(ALICE, input({ idempotencyKey: KEY }))).toEqual(ok({ kind: 'duplicate', value: visibleRecordAsPost(4, 'from r2', 7) }));
    expect(deps.bodies.get).toHaveBeenCalledWith('bodies/z');
  });

  it('passes a failed read of the resent post through unchanged', async () => {
    const { service, deps } = setup();
    const outage = new StorageUnavailableError();
    deps.posts.findByKey.mockReturnValue(okAsync({ kind: 'hit', post: { threadID: THREAD_ID, no: no(4) } }));
    deps.posts.require.mockReturnValue(errAsync(outage));

    expect((await service.create(ALICE, input({ idempotencyKey: KEY })))._unsafeUnwrapErr()).toBe(outage);
  });

  it('reports a post row that vanished under a resend as retryable', async () => {
    const { service, deps } = setup();
    deps.posts.findByKey.mockReturnValue(okAsync({ kind: 'hit', post: { threadID: THREAD_ID, no: no(4) } }));
    deps.posts.require.mockReturnValue(errAsync(new PostNotFoundError(THREAD_ID, no(4))));

    const error = (await service.create(ALICE, input({ idempotencyKey: KEY })))._unsafeUnwrapErr();
    expect(error).toBeInstanceOf(StorageUnavailableError);
    expect(error.cause).toEqual(new PostNotFoundError(THREAD_ID, no(4)));
  });
});

describe('post.get', () => {
  it('reads one post with its whole body', async () => {
    const { service } = setup();

    expect(await service.get(THREAD_ID, no(1))).toEqual(ok(visibleRecordAsPost(1, 'hello')));
  });

  it('shows a deleted post as deleted', async () => {
    const { service, deps } = setup();
    deps.posts.require.mockReturnValue(okAsync({ threadID: THREAD_ID, no: no(1), createdAt: NOW, state: { kind: 'deleted', deletedAt: 3, reason: 'spam' } }));

    expect(await service.get(THREAD_ID, no(1))).toEqual(ok({ threadID: THREAD_ID, no: 1, createdAt: NOW, state: { kind: 'deleted', deletedAt: 3, reason: 'spam' } }));
  });

  it('hides the posts of a deleted thread', async () => {
    const { service, deps } = setup();
    deps.threads.require.mockReturnValue(okAsync(threadRecord({ state: { kind: 'deleted', deletedAt: 1 } })));

    expect(await service.get(THREAD_ID, no(1))).toEqual(err(new ThreadNotFoundError(THREAD_ID)));
    expect(deps.posts.require).not.toHaveBeenCalled();
  });
});

describe('post.readChunk', () => {
  it('reads the body from an offset', async () => {
    const { service, deps } = setup();
    deps.posts.require.mockReturnValue(okAsync(visibleRecord(1, 'abcdef')));

    expect(await service.readChunk({ threadID: THREAD_ID, no: no(1), offset: 2, length: 3 })).toEqual(ok({ threadID: THREAD_ID, no: 1, text: 'cde', offset: 2, totalChars: 6, nextOffset: 5 }));
  });

  it('refuses a deleted post', async () => {
    const { service, deps } = setup();
    deps.posts.require.mockReturnValue(okAsync({ threadID: THREAD_ID, no: no(1), createdAt: NOW, state: { kind: 'deleted', deletedAt: 3, reason: 'x' } }));

    expect(await service.readChunk({ threadID: THREAD_ID, no: no(1) })).toEqual(err(new PostNotFoundError(THREAD_ID, no(1))));
  });
});

describe('chunkOf', () => {
  const base = { threadID: THREAD_ID, no: 1 as PostNo };

  it.each([
    [{}, 'a😀bc', { text: 'a😀bc', offset: 0, totalChars: 4, nextOffset: null }],
    [{ offset: 1, length: 2 }, 'a😀bc', { text: '😀b', offset: 1, totalChars: 4, nextOffset: 3 }],
    [{ offset: 3, length: 1 }, 'a😀bc', { text: 'c', offset: 3, totalChars: 4, nextOffset: null }],
    [{ offset: 4 }, 'a😀bc', { text: '', offset: 4, totalChars: 4, nextOffset: null }],
    [{ offset: 2, length: 5 }, 'a😀bc', { text: 'bc', offset: 2, totalChars: 4, nextOffset: null }],
  ])('%j of %s', (window, text, chunk) => {
    expect(chunkOf({ ...base, ...window }, text)).toEqual(ok({ ...base, ...chunk }));
  });

  it('reads DEFAULT_READ_MAX_CHARS by default', () => {
    const text = 'x'.repeat(DEFAULT_READ_MAX_CHARS + 1);

    expect(chunkOf(base, text).map((chunk) => [chunk.text.length, chunk.nextOffset])).toEqual(ok([DEFAULT_READ_MAX_CHARS, DEFAULT_READ_MAX_CHARS]));
  });

  it('refuses an offset past the end', () => {
    expect(chunkOf({ ...base, offset: 5 }, 'abcd')).toEqual(err(new ValidationError([{ path: 'offset', message: 'offset is past the end (4 characters)' }])));
  });
});
