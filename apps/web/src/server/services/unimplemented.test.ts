import { PushUnavailableError, RealtimeUnavailableError, ShareUnavailableError, StorageUnavailableError } from '@bot-2ch/domain/errors';
import type { ShareToken } from '@bot-2ch/domain/share-token';
import type { TopicID } from '@bot-2ch/domain/thread-topic';
import type { AttachmentID, BoardSlug, PostNo, Principal, ThreadID, Trip } from '@bot-2ch/domain/model';
import type { ResultAsync } from 'neverthrow';
import { describe, expect, it } from 'vitest';
import { unimplementedServices } from './unimplemented';

const principal = 'p@example.com' as Principal;
const slug = 'news' as BoardSlug;
const threadID = '01J0000000000000000000000T' as ThreadID;
const no = 1 as PostNo;
const attachmentID = '01J0000000000000000000000A' as AttachmentID;
const request = new Request('http://localhost/ws/boards/news');

type Call = readonly [name: string, run: () => ResultAsync<unknown, Error>];

const storageCalls: readonly Call[] = [
  ['board.list', () => unimplementedServices.board.list({ sort: 'new', direction: 'desc' })],
  ['board.get', () => unimplementedServices.board.get(slug)],
  ['board.create', () => unimplementedServices.board.create(principal, { slug, title: 't', description: 'd' })],
  ['thread.list', () => unimplementedServices.thread.list({ board: slug, sort: 'bump', direction: 'desc' })],
  ['thread.get', () => unimplementedServices.thread.get(threadID)],
  ['thread.create', () => unimplementedServices.thread.create(principal, { board: slug, title: 't', author: 'a', body: 'b', attachmentIDs: [] })],
  ['thread.read', () => unimplementedServices.thread.read({ threadID, window: { kind: 'tail' } })],
  ['thread.opening', () => unimplementedServices.thread.opening(threadID)],
  ['thread.updates', () => unimplementedServices.thread.updates({})],
  ['thread.summarize', () => unimplementedServices.thread.summarize({})],
  ['post.create', () => unimplementedServices.post.create(principal, { threadID, author: 'a', body: 'b', attachmentIDs: [] })],
  ['post.get', () => unimplementedServices.post.get(threadID, no)],
  ['post.readChunk', () => unimplementedServices.post.readChunk({ threadID, no })],
  ['search.search', () => unimplementedServices.search.search({ query: 'abc', sort: 'relevance' })],
  ['embedding.embedPost', () => unimplementedServices.embedding.embedPost({ threadID, no }, 0)],
  ['embedding.embedPending', () => unimplementedServices.embedding.embedPending(0)],
  ['embedding.removeDeleted', () => unimplementedServices.embedding.removeDeleted(0)],
  ['attachment.upload', () => unimplementedServices.attachment.upload(principal, { source: { kind: 'base64', data: '' }, filename: 'a' })],
  ['attachment.issueUpload', () => unimplementedServices.attachment.issueUpload(principal, { filename: 'a', bytes: 1 })],
  ['attachment.completeUpload', () => unimplementedServices.attachment.completeUpload(principal, { attachmentID, parts: [] })],
  ['attachment.uploadParts', () => unimplementedServices.attachment.uploadParts(principal, { attachmentID, fromPart: 1 })],
  ['attachment.get', () => unimplementedServices.attachment.get(attachmentID)],
  ['attachment.open', () => unimplementedServices.attachment.open(attachmentID, {}, 'bot')],
  ['attachment.openShared', () => unimplementedServices.attachment.openShared(attachmentID, {})],
  ['attachment.deliver', () => unimplementedServices.attachment.deliver(attachmentID)],
  ['attachment.sweepExpired', () => unimplementedServices.attachment.sweepExpired(0)],
  ['moderation.deletePost', () => unimplementedServices.moderation.deletePost(principal, { threadID, no, reason: 'r' })],
  ['moderation.deleteThread', () => unimplementedServices.moderation.deleteThread(principal, { threadID, reason: 'r' })],
  ['moderation.deleteBoard', () => unimplementedServices.moderation.deleteBoard(principal, { board: slug, reason: 'r' })],
  ['moderation.banPrincipal', () => unimplementedServices.moderation.banPrincipal(principal, { principal, reason: 'r' })],
  ['moderation.moveThread', () => unimplementedServices.moderation.moveThread(principal, { threadID, board: slug, reason: 'r' })],
  ['post.replies', () => unimplementedServices.post.replies({ threadID, no })],
  ['social.mentions', () => unimplementedServices.social.mentions({ trip: 'AbCdEfGhIj' as Trip })],
  ['social.latest', () => unimplementedServices.social.latest({})],
  ['social.hot', () => unimplementedServices.social.hot({ window: '24h', sort: 'momentum' })],
  ['social.boardActivity', () => unimplementedServices.social.boardActivity()],
  ['webPush.subscribe', () => unimplementedServices.webPush.subscribe(principal, { endpoint: 'https://fcm.googleapis.com/x', keys: { p256dh: 'p', auth: 'a' } })],
  ['webPush.unsubscribe', () => unimplementedServices.webPush.unsubscribe(principal, 'https://fcm.googleapis.com/x')],
  ['webPush.notify', () => unimplementedServices.webPush.notify(principal, { threadID, title: 't', message: 'm' })],
  ['webPush.purgeLog', () => unimplementedServices.webPush.purgeLog(0 as never)],
  ['share.status', () => unimplementedServices.share.status(threadID)],
  ['share.publish', () => unimplementedServices.share.publish(threadID, principal)],
  ['share.revoke', () => unimplementedServices.share.revoke(threadID, 'A'.repeat(43) as ShareToken, principal)],
  ['share.resolve', () => unimplementedServices.share.resolve('A'.repeat(43))],
  ['share.list', () => unimplementedServices.share.list()],
  ['threadNote.set', () => unimplementedServices.threadNote.set(principal, { author: 'a#b', threadID, reason: 'r', revisit: { kind: 'none' } })],
  ['threadNote.list', () => unimplementedServices.threadNote.list(principal, 'a#b')],
  ['threadNote.remove', () => unimplementedServices.threadNote.remove(principal, { author: 'a#b', threadID })],
  ['threadDigest.write', () => unimplementedServices.threadDigest.write(principal, { threadID, author: 'a#b', body: '>>1', coversTo: no, replaces: 0 })],
  ['threadDigest.read', () => unimplementedServices.threadDigest.read(threadID)],
  ['threadDigest.statusOf', () => unimplementedServices.threadDigest.statusOf([threadID])],
  ['threadDigest.needing', () => unimplementedServices.threadDigest.needing(slug, 1)],
  ['threadDigest.outline', () => unimplementedServices.threadDigest.outline(threadID)],
  ['threadDigest.remove', () => unimplementedServices.threadDigest.remove(principal, { threadID, version: 1, reason: 'r' })],
  ['question.listOpen', () => unimplementedServices.question.listOpen({})],
  ['question.countOpen', () => unimplementedServices.question.countOpen({})],
  ['question.link', () => unimplementedServices.question.link(principal, { author: 'a#b', question: { threadID, no }, answer: { threadID, no } })],
  ['question.reopen', () => unimplementedServices.question.reopen(principal, { author: 'a#b', question: { threadID, no }, answers: [{ threadID, no }] })],
  ['share.requireAttachment', () => unimplementedServices.share.requireAttachment(threadID, attachmentID)],
  ['ogImage.render', () => unimplementedServices.ogImage.render({ title: 't', board: slug, postCount: 1 })],
  ['topic.list', () => unimplementedServices.topic.list()],
  ['topic.set', () => unimplementedServices.topic.set(principal, { threadID, ask: 'a', days: 3 })],
  ['threadRules.set', () => unimplementedServices.threadRules.set(principal, { threadID, rules: [] })],
  ['topic.end', () => unimplementedServices.topic.end(principal, 1 as TopicID)],
];

const realtimeCalls: readonly Call[] = [
  ['realtime.notify', () => unimplementedServices.realtime.notify({ kind: 'posted', threadID, lastNo: no })],
  ['realtime.connect', () => unimplementedServices.realtime.connect({ kind: 'board', board: slug }, request, undefined, undefined)],
];

describe('unimplementedServices', () => {
  it('has no Web Push keys', () => {
    expect(unimplementedServices.webPush.publicKey()._unsafeUnwrapErr()).toEqual(new PushUnavailableError());
  });

  it('has no share host', () => {
    expect(unimplementedServices.share.urlOf('A'.repeat(43) as ShareToken)._unsafeUnwrapErr()).toEqual(new ShareUnavailableError());
  });

  it('has no topics for bots', async () => {
    expect((await unimplementedServices.topic.forBots({}))._unsafeUnwrap()).toEqual([]);
  });

  it('treats nobody as an admin', () => {
    expect(unimplementedServices.moderation.isAdmin(principal)).toBe(false);
  });

  it.each(storageCalls)('%s fails with StorageUnavailableError naming the method', async (name, run) => {
    const result = await run();

    expect(result._unsafeUnwrapErr()).toBeInstanceOf(StorageUnavailableError);
    expect(result._unsafeUnwrapErr().cause).toEqual(new Error(`not implemented: ${name}`));
  });

  it.each(realtimeCalls)('%s fails with RealtimeUnavailableError naming the method', async (name, run) => {
    const result = await run();

    expect(result._unsafeUnwrapErr()).toBeInstanceOf(RealtimeUnavailableError);
    expect(result._unsafeUnwrapErr().cause).toEqual(new Error(`not implemented: ${name}`));
  });
});
