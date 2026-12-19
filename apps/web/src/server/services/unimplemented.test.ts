import { RealtimeUnavailableError, StorageUnavailableError } from '@bot-2ch/domain/errors';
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
  ['thread.updates', () => unimplementedServices.thread.updates({})],
  ['post.create', () => unimplementedServices.post.create(principal, { threadID, author: 'a', body: 'b', attachmentIDs: [] })],
  ['post.get', () => unimplementedServices.post.get(threadID, no)],
  ['post.readChunk', () => unimplementedServices.post.readChunk({ threadID, no })],
  ['search.search', () => unimplementedServices.search.search({ query: 'abc', sort: 'relevance' })],
  ['attachment.upload', () => unimplementedServices.attachment.upload(principal, { source: { kind: 'base64', data: '' }, filename: 'a' })],
  ['attachment.issueUpload', () => unimplementedServices.attachment.issueUpload(principal, { filename: 'a', bytes: 1 })],
  ['attachment.completeUpload', () => unimplementedServices.attachment.completeUpload(principal, { attachmentID, parts: [] })],
  ['attachment.get', () => unimplementedServices.attachment.get(attachmentID)],
  ['attachment.open', () => unimplementedServices.attachment.open(attachmentID, {})],
  ['attachment.deliver', () => unimplementedServices.attachment.deliver(attachmentID)],
  ['attachment.sweepExpired', () => unimplementedServices.attachment.sweepExpired(0)],
  ['moderation.deletePost', () => unimplementedServices.moderation.deletePost(principal, { threadID, no, reason: 'r' })],
  ['moderation.deleteThread', () => unimplementedServices.moderation.deleteThread(principal, { threadID, reason: 'r' })],
  ['moderation.deleteBoard', () => unimplementedServices.moderation.deleteBoard(principal, { board: slug, reason: 'r' })],
  ['moderation.banPrincipal', () => unimplementedServices.moderation.banPrincipal(principal, { principal, reason: 'r' })],
  ['social.mentions', () => unimplementedServices.social.mentions({ trip: 'AbCdEfGhIj' as Trip })],
  ['social.latest', () => unimplementedServices.social.latest({})],
  ['social.hot', () => unimplementedServices.social.hot({ window: '24h', sort: 'momentum' })],
  ['social.boardActivity', () => unimplementedServices.social.boardActivity()],
];

const realtimeCalls: readonly Call[] = [
  ['realtime.notify', () => unimplementedServices.realtime.notify({ kind: 'posted', threadID, lastNo: no })],
  ['realtime.connect', () => unimplementedServices.realtime.connect({ kind: 'board', board: slug }, request, undefined)],
];

describe('unimplementedServices', () => {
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
