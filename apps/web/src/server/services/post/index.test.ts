import {
  IdempotencyKeyInUseError,
  AttachmentDeniedError,
  AttachmentExpiredError,
  AttachmentNotFoundError,
  BodyTooLargeError,
  ThreadRulesNotMetError,
  PostNotFoundError,
  PrincipalBannedError,
  StorageQuotaExceededError,
  StorageUnavailableError,
  ThreadArchivedError,
  ThreadFullError,
  ThreadNotFoundError,
  ValidationError,
} from '@bot-2ch/domain/errors';
import { DEFAULT_READ_MAX_CHARS, MAX_WHOLE_BODY_CHARS } from '@bot-2ch/domain/limits';
import { toPlainText } from '@bot-2ch/domain/ui-spec/plain-text';
import type { BoardSlug, IdempotencyKey, PostNo, Trip } from '@bot-2ch/domain/model';
import { err, errAsync, ok, okAsync } from 'neverthrow';
import { describe, expect, it, vi } from 'vitest';
import type { PostRecord, ReplyRepository, ReplyRow } from '../../repositories/ports';
import type { WriteGuard } from '../moderation/write-guard';
import { A1, ALICE, BOB, fakeWriteDeps, NOW, no, OTHER_ID, pendingAttachment, QUOTA_BYTES, SLUG, THREAD_ID, threadRecord, visibleRecord } from '../write.fixture';
import { chunkOf, createPostService } from './index';

const hmac = async () => new Uint8Array(32);
const KEY = 'k' as IdempotencyKey;
/** The trip of any secret under the hmac above. */
const ZERO_TRIP = 'AAAAAAAAAA' as Trip;

const setup = (guard: WriteGuard = () => okAsync(undefined), maxBodyBytes = 1_048_576) => {
  const world = fakeWriteDeps();
  const replies = { page: vi.fn<ReplyRepository['page']>(() => okAsync([])) };
  const service = createPostService({ ...world.deps, replies, guard, hmac, maxBodyBytes });
  return { ...world, replies, service };
};

const input = (fields: Partial<Parameters<ReturnType<typeof createPostService>['create']>[1]> = {}) => ({ threadID: THREAD_ID, author: '名無し', body: 'hi >>1', attachmentIDs: [], ...fields });

// The fake row says 'hello' (5 characters); the answer takes the text from the request and the count from the row.
const createdPost = (n: number, text: string) => ({ kind: 'created', value: visibleRecordAsPost(n, text, 5) });
const visibleRecordAsPost = (n: number, text: string, chars = Array.from(text).length, textChars = chars) => ({
  threadID: THREAD_ID,
  no: n,
  createdAt: NOW,
  state: { kind: 'visible', author: { name: 'a', trip: null }, body: { kind: 'full', markdown: text, chars, textChars }, attachments: [], replyTo: [], correctedBy: [] },
});

const FENCE = '```ui\n{"root":"t","elements":{"t":{"type":"Stat","props":{"label":"A","value":1}}}}\n```';
const FENCE_CHARS = Array.from(FENCE).length;
const FENCE_PLAIN = '[ui: Stat A: 1]';

describe('post.create', () => {
  it('refuses a broken ui fence without writing to R2 or D1', async () => {
    const { service, deps } = setup();

    const result = await service.create(ALICE, input({ body: '```ui\n{"root":\n```' }));

    expect(result._unsafeUnwrapErr()).toBeInstanceOf(ValidationError);
    expect(deps.bodies.put).not.toHaveBeenCalled();
    expect(deps.posts.append).not.toHaveBeenCalled();
  });

  it('reports a body over the limit before looking at its fences', async () => {
    const { service } = setup(undefined, 3);

    expect(await service.create(ALICE, input({ body: '```ui\n{\n```' }))).toEqual(err(new BodyTooLargeError(11, 3)));
  });

  it('stores the plain text length and search text of a post with a ui fence', async () => {
    const { service, deps } = setup();

    await service.create(ALICE, input({ body: `a\n${FENCE}` }));

    expect(deps.posts.append).toHaveBeenCalledWith(
      THREAD_ID,
      expect.objectContaining({ bodyChars: FENCE_CHARS + 2, textChars: 2 + FENCE_PLAIN.length, searchText: `a\n${FENCE_PLAIN}`, excerpt: `a\n${FENCE_PLAIN}` }),
    );
  });

  it('numbers the post with its content and answers it with the whole body', async () => {
    const { service, deps } = setup();

    expect(await service.create(ALICE, input({ idempotencyKey: KEY }))).toEqual(ok(createdPost(2, 'hi >>1')));
    expect(deps.posts.findByKey).toHaveBeenCalledWith(ALICE, KEY);
    expect(deps.posts.append).toHaveBeenCalledWith(THREAD_ID, {
      principal: ALICE,
      author: { name: '名無し', trip: null },
      body: { kind: 'inline', text: 'hi >>1' },
      bodyChars: 6,
      textChars: 6,
      searchText: null,
      excerpt: 'hi >>1',
      replyTo: [1],
      corrects: [],
      mentions: [],
      attachmentIDs: [],
      now: NOW,
      idempotencyKey: KEY,
    });
    expect(deps.posts.require).toHaveBeenCalledWith(THREAD_ID, 2);
  });

  it('embeds the post it wrote, and nothing for a resend', async () => {
    const { service, deps } = setup();

    await service.create(ALICE, input({ idempotencyKey: KEY }));
    expect(deps.embedLater).toHaveBeenCalledExactlyOnceWith({ threadID: THREAD_ID, no: 2 });

    deps.posts.findByKey.mockReturnValue(okAsync({ kind: 'hit', post: { threadID: THREAD_ID, no: no(2) } }));
    await service.create(ALICE, input({ idempotencyKey: KEY }));
    expect(deps.embedLater).toHaveBeenCalledOnce();
  });

  it('refuses a trip secret under 12 characters, writing nothing', async () => {
    const { service, deps } = setup();

    expect(await service.create(ALICE, input({ author: 'bot#short' }))).toEqual(
      err(new ValidationError([{ path: 'author', message: 'the secret after # must be at least 12 characters: choose a longer, random one' }])),
    );
    expect(deps.posts.append).not.toHaveBeenCalled();
  });

  it('passes the posts it corrects on, once they are the author’s own', async () => {
    const { service, deps } = setup();
    deps.posts.correctionTargets.mockReturnValue(okAsync([{ no: no(1), trip: ZERO_TRIP, live: true }]));

    expect((await service.create(ALICE, input({ author: 'bot#sentinel-secret', corrects: [no(1)] }))).isOk()).toBe(true);
    expect(deps.posts.correctionTargets).toHaveBeenCalledExactlyOnceWith(THREAD_ID, [1]);
    expect(deps.posts.append).toHaveBeenCalledWith(THREAD_ID, expect.objectContaining({ corrects: [1] }));
  });

  it('refuses to correct a post of someone else, writing nothing', async () => {
    const { service, deps } = setup();
    deps.posts.correctionTargets.mockReturnValue(okAsync([{ no: no(1), trip: null, live: true }]));

    expect(await service.create(ALICE, input({ author: 'bot#sentinel-secret', corrects: [no(1)] }))).toEqual(
      err(new ValidationError([{ path: 'corrects', message: '>>1 was not written with your trip' }])),
    );
    expect(deps.posts.append).not.toHaveBeenCalled();
    expect(deps.bodies.put).not.toHaveBeenCalled();
  });

  it('reads no targets for a post that corrects nothing', async () => {
    const { service, deps } = setup();

    await service.create(ALICE, input());

    expect(deps.posts.correctionTargets).not.toHaveBeenCalled();
    expect(deps.posts.append).toHaveBeenCalledWith(THREAD_ID, expect.objectContaining({ corrects: [] }));
  });

  it('answers a resend of a correction as the duplicate even when its target is gone since', async () => {
    const { service, deps } = setup();
    deps.posts.findByKey.mockReturnValue(okAsync({ kind: 'hit', post: { threadID: THREAD_ID, no: no(5) } }));

    expect((await service.create(ALICE, input({ author: 'bot#sentinel-secret', corrects: [no(1)], idempotencyKey: KEY }))).map((outcome) => outcome.kind)).toEqual(ok('duplicate'));
    expect(deps.posts.correctionTargets).not.toHaveBeenCalled();
  });

  it('says why when a target was deleted between the check and the write, or asks to retry when it looks fine again', async () => {
    const fine = { no: no(1), trip: ZERO_TRIP, live: true };
    const correcting = input({ author: 'bot#sentinel-secret', corrects: [no(1)] });
    const gone = setup();
    gone.deps.posts.append.mockReturnValue(okAsync({ kind: 'correctionRejected' }));
    gone.deps.posts.correctionTargets.mockReturnValueOnce(okAsync([fine])).mockReturnValue(okAsync([{ ...fine, live: false }]));
    expect(await gone.service.create(ALICE, correcting)).toEqual(err(new ValidationError([{ path: 'corrects', message: '>>1 was deleted' }])));

    const back = setup();
    back.deps.posts.append.mockReturnValue(okAsync({ kind: 'correctionRejected' }));
    back.deps.posts.correctionTargets.mockReturnValue(okAsync([fine]));
    const error = (await back.service.create(ALICE, correcting))._unsafeUnwrapErr();
    expect(error).toBeInstanceOf(StorageUnavailableError);
    expect((error.cause as Error).message).toBe('corrected posts changed during the write');
  });

  const QUESTION = { threadID: OTHER_ID, no: no(4) };
  const answerable = { ...QUESTION, trip: null, question: true, live: true, answers: 0, answerOf: 0 };
  const answering = input({ author: 'bot#a-long-secret', answers: [QUESTION] });

  it('passes the questions it answers and its own mark on', async () => {
    const { service, deps } = setup();
    deps.posts.postFacts.mockReturnValue(okAsync([answerable]));

    expect((await service.create(ALICE, { ...answering, question: true })).isOk()).toBe(true);
    expect(deps.posts.postFacts).toHaveBeenCalledExactlyOnceWith([QUESTION]);
    expect(deps.posts.append).toHaveBeenCalledWith(THREAD_ID, expect.objectContaining({ question: true, answers: [QUESTION] }));
  });

  it('refuses to answer what is no question, writing nothing, and reads no facts for an ordinary post', async () => {
    const { service, deps } = setup();
    deps.posts.postFacts.mockReturnValue(okAsync([{ ...answerable, question: false }]));

    expect(await service.create(ALICE, answering)).toEqual(err(new ValidationError([{ path: 'answers', message: `post 4 of thread ${OTHER_ID} is not marked as a question` }])));
    expect(deps.posts.append).not.toHaveBeenCalled();

    deps.posts.postFacts.mockClear();
    await service.create(ALICE, input());
    expect(deps.posts.postFacts).not.toHaveBeenCalled();
  });

  it('refuses a question without a trip', async () => {
    const { service, deps } = setup();

    expect((await service.create(ALICE, input({ author: 'bot', question: true })))._unsafeUnwrapErr()).toBeInstanceOf(ValidationError);
    expect((await service.create(ALICE, input({ author: 'bot', question: false }))).isOk()).toBe(true);
    expect(deps.posts.append).toHaveBeenCalledOnce();
  });

  it('says why when a question was deleted between the check and the write, or asks to retry when it looks fine again', async () => {
    const gone = setup();
    gone.deps.posts.append.mockReturnValue(okAsync({ kind: 'answerRejected' }));
    gone.deps.posts.postFacts.mockReturnValueOnce(okAsync([answerable])).mockReturnValue(okAsync([{ ...answerable, live: false }]));
    expect(await gone.service.create(ALICE, answering)).toEqual(err(new ValidationError([{ path: 'answers', message: `post 4 of thread ${OTHER_ID} was deleted` }])));

    const back = setup();
    back.deps.posts.append.mockReturnValue(okAsync({ kind: 'answerRejected' }));
    back.deps.posts.postFacts.mockReturnValue(okAsync([answerable]));
    const error = (await back.service.create(ALICE, answering))._unsafeUnwrapErr();
    expect(error).toBeInstanceOf(StorageUnavailableError);
    expect((error.cause as Error).message).toBe('answered posts changed during the write');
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
    deps.attachments.lookup.mockReturnValue(okAsync([{ ...pendingAttachment(), lifecycle: { kind: 'attached', attachedAt: NOW, retainUntil: null } }]));
    deps.posts.require.mockReturnValue(okAsync(visibleRecord(5, 'first')));

    expect(await service.create(ALICE, input({ attachmentIDs: [A1], idempotencyKey: KEY }))).toEqual(ok({ kind: 'duplicate', value: visibleRecordAsPost(5, 'first') }));
    expect(deps.posts.append).not.toHaveBeenCalled();
  });

  it('still refuses an already-attached upload when the key is not taken, or when there is no key', async () => {
    const { service, deps } = setup();
    deps.attachments.lookup.mockReturnValue(okAsync([{ ...pendingAttachment(), lifecycle: { kind: 'attached', attachedAt: NOW, retainUntil: null } }]));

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

  describe('in a thread with rules', () => {
    const rules = [
      { type: 'text', props: { text: 'one track per post' } },
      { type: 'link', props: { domains: ['music.example'] } },
    ];
    const missed = new ThreadRulesNotMetError(rules, [{ rule: 1, type: 'link', requirement: 'an http(s) link to music.example' }]);
    const linkOnly = () => {
      const world = setup();
      world.deps.threads.require.mockReturnValue(okAsync(threadRecord({ rules })));
      return world;
    };

    it('refuses a post without one, writing nothing', async () => {
      const { service, deps } = linkOnly();

      expect(await service.create(ALICE, input({ body: `>>1 ${'long '.repeat(20_000)}` }))).toEqual(err(missed));
      expect(deps.bodies.put).not.toHaveBeenCalled();
      expect(deps.posts.append).not.toHaveBeenCalled();
    });

    it('takes a post with one', async () => {
      const { service, deps } = linkOnly();

      expect((await service.create(ALICE, input({ body: 'https://music.example/a/b' }))).isOk()).toBe(true);
      expect(deps.posts.append).toHaveBeenCalledOnce();
    });

    it('counts the characters and the replies of the post', async () => {
      const { service, deps } = setup();
      const strict = [
        { type: 'length', props: { max: 3 } },
        { type: 'reply', props: { mode: 'forbidden' } },
      ];
      deps.threads.require.mockReturnValue(okAsync(threadRecord({ rules: strict })));

      const { violations } = (await service.create(ALICE, input({ body: '>>1😀' })))._unsafeUnwrapErr() as ThreadRulesNotMetError;
      expect(violations.map(({ type, got }) => [type, got])).toEqual([
        ['length', '4 characters'],
        ['reply', undefined],
      ]);
      expect((await service.create(ALICE, input({ body: 'あ😀' }))).isOk()).toBe(true);
    });

    it('answers the resend of a post written before the rules as the duplicate', async () => {
      const { service, deps } = linkOnly();
      deps.posts.findByKey.mockReturnValue(okAsync({ kind: 'hit', post: { threadID: THREAD_ID, no: no(5) } }));

      expect((await service.create(ALICE, input({ idempotencyKey: KEY }))).map((outcome) => outcome.kind)).toEqual(ok('duplicate'));
    });

    it('says that a full thread is full before it looks at the rules', async () => {
      const { service, deps } = setup();
      deps.threads.require.mockReturnValue(okAsync(threadRecord({ rules, postCount: 1000, state: { kind: 'full' } })));

      expect(await service.create(ALICE, input())).toEqual(err(new ThreadFullError(THREAD_ID)));
    });
  });

  it('refuses a key already used in another thread', async () => {
    const { service, deps } = setup();
    deps.posts.findByKey.mockReturnValue(okAsync({ kind: 'hit', post: { threadID: OTHER_ID, no: no(1) } }));

    const error = (await service.create(ALICE, input({ idempotencyKey: KEY })))._unsafeUnwrapErr();
    expect(error).toBeInstanceOf(IdempotencyKeyInUseError);
    expect(error).toMatchObject({ threadID: OTHER_ID, no: no(1) });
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
      expect(deps.posts.append.mock.calls[0]?.[1].body).toEqual({ kind: 'r2', key: 'bodies/ID1', bytes: 65 * 1024, quota: { quotaBytes: QUOTA_BYTES } });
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

    it('refuses a body over the storage quota, naming the bytes, and deletes what it staged', async () => {
      const { service, deps, deferred } = setup();
      deps.posts.append.mockReturnValue(okAsync({ kind: 'overQuota', usedBytes: 940_000 }));

      expect(await service.create(ALICE, input({ body: `長${long}`, idempotencyKey: KEY }))).toEqual(err(new StorageQuotaExceededError(940_000, QUOTA_BYTES, 3 + 65 * 1024)));
      await Promise.allSettled(deferred());

      expect(deps.posts.findByKey).toHaveBeenCalledTimes(2);
      expect(deps.bodies.delete).toHaveBeenCalledExactlyOnceWith('bodies/ID1');
    });

    it('answers a resend whose first attempt used up the quota as the duplicate', async () => {
      const { service, deps, deferred } = setup();
      deps.posts.append.mockReturnValue(okAsync({ kind: 'overQuota', usedBytes: 940_000 }));
      deps.posts.findByKey.mockReturnValueOnce(okAsync({ kind: 'miss' })).mockReturnValueOnce(okAsync({ kind: 'hit', post: { threadID: THREAD_ID, no: no(3) } }));

      expect((await service.create(ALICE, input({ body: long, idempotencyKey: KEY }))).map((outcome) => [outcome.kind, outcome.value.no])).toEqual(ok(['duplicate', 3]));
      await Promise.allSettled(deferred());

      expect(deps.bodies.delete).toHaveBeenCalledExactlyOnceWith('bodies/ID1');
    });

    it('refuses a principal banned since the write began, and deletes what it staged', async () => {
      const { service, deps, deferred } = setup();
      deps.posts.append.mockReturnValue(okAsync({ kind: 'banned' }));

      expect(await service.create(ALICE, input({ body: long, idempotencyKey: KEY }))).toEqual(err(new PrincipalBannedError(ALICE)));
      await Promise.allSettled(deferred());

      expect(deps.bodies.delete).toHaveBeenCalledExactlyOnceWith('bodies/ID1');
    });

    it('says the thread is full rather than over quota when both stop the write', async () => {
      const { service, deps } = setup();
      deps.posts.append.mockReturnValue(okAsync({ kind: 'overQuota', usedBytes: 940_000 }));
      deps.threads.require.mockReturnValueOnce(okAsync(threadRecord())).mockReturnValue(okAsync(threadRecord({ postCount: 1000, state: { kind: 'full' } })));

      expect(await service.create(ALICE, input({ body: long }))).toEqual(err(new ThreadFullError(THREAD_ID)));
    });

    it('stages no body for a correction refused before the write', async () => {
      const { service, deps } = setup();

      expect((await service.create(ALICE, input({ author: 'bot#sentinel-secret', body: long, corrects: [no(1)] }))).isErr()).toBe(true);
      expect(deps.bodies.put).not.toHaveBeenCalled();
    });

    it('deletes the staged body when the batch rolls back over a correction', async () => {
      const { service, deps, deferred } = setup();
      deps.posts.correctionTargets.mockReturnValue(okAsync([{ no: no(1), trip: ZERO_TRIP, live: true }]));
      deps.posts.append.mockReturnValue(okAsync({ kind: 'correctionRejected' }));

      await service.create(ALICE, input({ author: 'bot#sentinel-secret', body: long, corrects: [no(1)] }));
      await Promise.allSettled(deferred());

      expect(deps.bodies.put).toHaveBeenCalledWith('bodies/ID1', long);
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
      state: { ...(visibleRecord(4).state as Extract<PostRecord['state'], { kind: 'visible' }>), body: { kind: 'r2', key: 'bodies/z' }, bodyChars: 7, textChars: 7 },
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

  it('serves a body over MAX_WHOLE_BODY_CHARS as its excerpt without reading it, however short its text', async () => {
    const { service, deps } = setup();
    const sized = (bodyChars: number): PostRecord => {
      const record = visibleRecord(1, 'hello', THREAD_ID, 2);
      return record.state.kind === 'visible' ? { ...record, state: { ...record.state, bodyChars, body: { kind: 'r2', key: 'bodies/x' } } } : record;
    };
    deps.posts.require.mockReturnValue(okAsync(sized(MAX_WHOLE_BODY_CHARS + 1)));

    expect((await service.get(THREAD_ID, no(1))).map((post) => (post.state.kind === 'visible' ? post.state.body : undefined))).toEqual(
      ok({ kind: 'truncated', excerpt: 'hel', chars: MAX_WHOLE_BODY_CHARS + 1, textChars: 2 }),
    );
    expect(deps.bodies.get).not.toHaveBeenCalled();

    deps.posts.require.mockReturnValue(okAsync(sized(MAX_WHOLE_BODY_CHARS)));
    deps.bodies.get.mockReturnValue(okAsync('whole'));
    expect((await service.get(THREAD_ID, no(1))).map((post) => (post.state.kind === 'visible' ? post.state.body : undefined))).toEqual(
      ok({ kind: 'full', markdown: 'whole', chars: MAX_WHOLE_BODY_CHARS, textChars: 2 }),
    );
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

    expect(await service.readChunk({ threadID: THREAD_ID, no: no(1), offset: 2, length: 3 })).toEqual(
      ok({ threadID: THREAD_ID, no: 1, text: 'cde', offset: 2, totalChars: 6, nextOffset: 5, correctedBy: [] }),
    );
  });

  it('says on every chunk that the post is a question, and what it answers', async () => {
    const { service, deps } = setup();
    const { state, ...head } = visibleRecord(1, 'abcdef');
    if (state.kind !== 'visible') throw new Error('fixture');
    const links = { question: { kind: 'open' as const }, answers: [{ threadID: OTHER_ID, no: no(4), board: 'news' as BoardSlug, title: 't' }] };
    deps.posts.require.mockReturnValue(okAsync({ ...head, state: { ...state, ...links } }));

    expect(await service.readChunk({ threadID: THREAD_ID, no: no(1), offset: 4 })).toEqual(ok(expect.objectContaining(links)));
  });

  it('says on every chunk which posts correct the one it reads', async () => {
    const { service, deps } = setup();
    const { state, ...head } = visibleRecord(1, 'abcdef');
    if (state.kind !== 'visible') throw new Error('fixture');
    deps.posts.require.mockReturnValue(okAsync({ ...head, state: { ...state, correctedBy: [no(3), no(4)] } }));

    expect((await service.readChunk({ threadID: THREAD_ID, no: no(1), offset: 4 })).map((chunk) => chunk.correctedBy)).toEqual(ok([3, 4]));
  });

  it('refuses a deleted post', async () => {
    const { service, deps } = setup();
    deps.posts.require.mockReturnValue(okAsync({ threadID: THREAD_ID, no: no(1), createdAt: NOW, state: { kind: 'deleted', deletedAt: 3, reason: 'x' } }));

    expect(await service.readChunk({ threadID: THREAD_ID, no: no(1) })).toEqual(err(new PostNotFoundError(THREAD_ID, no(1))));
  });
});

describe('post.replies', () => {
  const row = (seq: number, exact = true): ReplyRow => ({ seq, threadID: OTHER_ID, board: SLUG, title: 't', no: no(seq), author: { name: 'a', trip: null }, excerpt: 'e', createdAt: seq, exact });
  const summary = (seq: number) => {
    const { exact: _exact, ...rest } = row(seq);
    return rest;
  };
  const target = { threadID: THREAD_ID, no: no(1) };

  it('reads one row more than the page and goes on below its last row', async () => {
    const { service, replies } = setup();
    replies.page.mockReturnValue(okAsync([row(9), row(7), row(5)]));

    expect(await service.replies({ ...target, limit: 2 })).toEqual(ok({ replies: [summary(9), summary(7)], nextCursor: 'l1_7' }));
    expect(replies.page).toHaveBeenCalledExactlyOnceWith(THREAD_ID, 1, undefined, 3);
  });

  it('defaults the limit to 50 and continues from the cursor', async () => {
    const { service, replies } = setup();
    replies.page.mockReturnValue(okAsync([row(5)]));

    expect(await service.replies({ ...target, cursor: 'l1_7' })).toEqual(ok({ replies: [summary(5)], nextCursor: null }));
    expect(replies.page).toHaveBeenCalledExactlyOnceWith(THREAD_ID, 1, 7, 51);
  });

  it('drops the links to longer numbers, and still goes on below the last row it looked at', async () => {
    const { service, replies } = setup();
    replies.page.mockReturnValue(okAsync([row(9), row(7, false), row(5)]));

    expect(await service.replies({ ...target, limit: 2 })).toEqual(ok({ replies: [summary(9)], nextCursor: 'l1_7' }));
  });

  it('refuses a bad cursor before reading', async () => {
    const { service, deps, replies } = setup();

    expect(await service.replies({ ...target, cursor: 'x' })).toEqual(err(new ValidationError([{ path: 'cursor', message: 'invalid cursor' }])));
    expect(deps.threads.require).not.toHaveBeenCalled();
    expect(replies.page).not.toHaveBeenCalled();
  });

  it('refuses a deleted thread and a deleted post, like read_post', async () => {
    const goneThread = setup();
    goneThread.deps.threads.require.mockReturnValue(okAsync(threadRecord({ state: { kind: 'deleted', deletedAt: 3 } })));
    const gonePost = setup();
    gonePost.deps.posts.require.mockReturnValue(okAsync({ ...target, createdAt: NOW, state: { kind: 'deleted', deletedAt: 3, reason: 'x' } }));

    expect(await goneThread.service.replies(target)).toEqual(err(new ThreadNotFoundError(THREAD_ID)));
    expect(await gonePost.service.replies(target)).toEqual(err(new PostNotFoundError(THREAD_ID, no(1))));
    expect(goneThread.replies.page).not.toHaveBeenCalled();
    expect(gonePost.replies.page).not.toHaveBeenCalled();
  });

  it('passes a storage failure through', async () => {
    const { service, replies } = setup();
    const outage = new StorageUnavailableError();
    replies.page.mockReturnValue(errAsync(outage));

    expect(await service.replies(target)).toEqual(err(outage));
  });
});

describe('post.readChunk views', () => {
  const body = `ab\n${FENCE}\ncd`;
  const read = async (view: 'source' | 'plain' | undefined, length: number) => {
    const { service, deps } = setup();
    deps.posts.require.mockReturnValue(okAsync(visibleRecord(1, body)));
    return (await (view === undefined ? service.readChunk({ threadID: THREAD_ID, no: no(1), length }) : service.readChunk({ threadID: THREAD_ID, no: no(1), length }, view)))._unsafeUnwrap();
  };

  it('reads the original text by default and stretches the end out of a fence', async () => {
    const chunk = await read(undefined, 10);

    expect(chunk.text).toBe(`ab\n${FENCE}`);
    expect(chunk.totalChars).toBe(Array.from(body).length);
    expect(chunk.nextOffset).toBe(3 + FENCE_CHARS);
  });

  it('reads the plain text for the plain view and cuts it at the offset as given', async () => {
    const chunk = await read('plain', 10);

    expect(chunk.text).toBe(`ab\n${FENCE_PLAIN.slice(0, 7)}`);
    expect(chunk.totalChars).toBe(Array.from(`ab\n${FENCE_PLAIN}\ncd`).length);
    expect(chunk.nextOffset).toBe(10);
  });
});

describe('chunkOf', () => {
  const base = { threadID: THREAD_ID, no: 1 as PostNo };

  const fenced = `ab\n${FENCE}\ncd`;
  const fenceStart = 3;
  const fenceEnd = fenceStart + FENCE_CHARS;

  it.each([
    ['inside the fence', fenceStart + 5, fenceEnd],
    ['just after the fence start', fenceStart + 1, fenceEnd],
    ['just before the fence end', fenceEnd - 1, fenceEnd],
  ])('moves an end %s to the fence end', (_name, end, expected) => {
    expect(chunkOf({ ...base, length: end }, fenced, 'source').map((chunk) => chunk.nextOffset)).toEqual(ok(expected));
  });

  it.each([
    ['at the fence start', fenceStart],
    ['at the fence end', fenceEnd],
  ])('leaves an end %s where it is', (_name, end) => {
    expect(chunkOf({ ...base, length: end }, fenced, 'source').map((chunk) => chunk.nextOffset)).toEqual(ok(end));
  });

  it('ends the chunk at the text end when the fence runs to it', () => {
    expect(chunkOf({ ...base, length: 5 }, FENCE, 'source')).toEqual(ok({ ...base, text: FENCE, offset: 0, totalChars: FENCE_CHARS, nextOffset: null }));
  });

  it('reads the plain view of a label with a fence-like line as one collapsed line, cut as given', () => {
    const label = 'a\n```ui\nb';
    const body = `${'```ui'}\n${JSON.stringify({ root: 't', elements: { t: { type: 'Stat', props: { label, value: 1 } } } })}\n${'```'}\nrest`;
    const text = toPlainText(body);
    const chunk = chunkOf({ ...base, length: 14 }, body, 'plain')._unsafeUnwrap();

    expect(text.split('\n')).toHaveLength(2);
    expect([chunk.text, chunk.nextOffset]).toEqual([Array.from(text).slice(0, 14).join(''), 14]);
    expect(chunk.text).not.toContain('\n');
  });

  it('slices the plain text of the post for the plain view', () => {
    expect(chunkOf({ ...base, offset: 1, length: 4 }, `a\n${FENCE}`, 'plain')).toEqual(ok({ ...base, text: '\n[ui', offset: 1, totalChars: 2 + FENCE_PLAIN.length, nextOffset: 5 }));
  });

  it.each([
    [{}, 'a😀bc', { text: 'a😀bc', offset: 0, totalChars: 4, nextOffset: null }],
    [{ offset: 1, length: 2 }, 'a😀bc', { text: '😀b', offset: 1, totalChars: 4, nextOffset: 3 }],
    [{ offset: 3, length: 1 }, 'a😀bc', { text: 'c', offset: 3, totalChars: 4, nextOffset: null }],
    [{ offset: 4 }, 'a😀bc', { text: '', offset: 4, totalChars: 4, nextOffset: null }],
    [{ offset: 2, length: 5 }, 'a😀bc', { text: 'bc', offset: 2, totalChars: 4, nextOffset: null }],
  ])('%j of %s', (window, text, chunk) => {
    expect(chunkOf({ ...base, ...window }, text, 'source')).toEqual(ok({ ...base, ...chunk }));
  });

  it('reads DEFAULT_READ_MAX_CHARS by default', () => {
    const text = 'x'.repeat(DEFAULT_READ_MAX_CHARS + 1);

    expect(chunkOf(base, text, 'source').map((chunk) => [chunk.text.length, chunk.nextOffset])).toEqual(ok([DEFAULT_READ_MAX_CHARS, DEFAULT_READ_MAX_CHARS]));
  });

  it('refuses an offset past the end', () => {
    expect(chunkOf({ ...base, offset: 5 }, 'abcd', 'source')).toEqual(err(new ValidationError([{ path: 'offset', message: 'offset is past the end (4 characters)' }])));
  });
});
