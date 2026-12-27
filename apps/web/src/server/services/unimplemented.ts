import { PushUnavailableError, RealtimeUnavailableError, ShareUnavailableError, StorageUnavailableError } from '@bot-2ch/domain/errors';
import { err, errAsync, okAsync } from 'neverthrow';
import type { Services } from './types';

// Services before Phase 2 wires D1 / R2 / the Room DO: every call fails as unavailable (503, retryable).
const storage = (method: string) => () => errAsync(new StorageUnavailableError({ cause: new Error(`not implemented: ${method}`) }));
const realtime = (method: string) => () => errAsync(new RealtimeUnavailableError({ cause: new Error(`not implemented: ${method}`) }));

export const unimplementedServices: Services = {
  board: { list: storage('board.list'), get: storage('board.get'), create: storage('board.create') },
  thread: {
    list: storage('thread.list'),
    get: storage('thread.get'),
    create: storage('thread.create'),
    read: storage('thread.read'),
    opening: storage('thread.opening'),
    updates: storage('thread.updates'),
    summarize: storage('thread.summarize'),
  },
  post: { create: storage('post.create'), get: storage('post.get'), readChunk: storage('post.readChunk'), replies: storage('post.replies') },
  search: { search: storage('search.search') },
  embedding: { embedPost: storage('embedding.embedPost'), embedPending: storage('embedding.embedPending'), removeDeleted: storage('embedding.removeDeleted') },
  realtime: { notify: realtime('realtime.notify'), connect: realtime('realtime.connect') },
  attachment: {
    upload: storage('attachment.upload'),
    issueUpload: storage('attachment.issueUpload'),
    completeUpload: storage('attachment.completeUpload'),
    uploadParts: storage('attachment.uploadParts'),
    get: storage('attachment.get'),
    open: storage('attachment.open'),
    openShared: storage('attachment.openShared'),
    deliver: storage('attachment.deliver'),
    sweepExpired: storage('attachment.sweepExpired'),
  },
  moderation: {
    deletePost: storage('moderation.deletePost'),
    deleteThread: storage('moderation.deleteThread'),
    deleteBoard: storage('moderation.deleteBoard'),
    banPrincipal: storage('moderation.banPrincipal'),
    moveThread: storage('moderation.moveThread'),
    isAdmin: () => false,
  },
  social: { mentions: storage('social.mentions'), latest: storage('social.latest'), hot: storage('social.hot'), boardActivity: storage('social.boardActivity') },
  webPush: {
    publicKey: () => err(new PushUnavailableError()),
    subscribe: storage('webPush.subscribe'),
    unsubscribe: storage('webPush.unsubscribe'),
    notify: storage('webPush.notify'),
    purgeLog: storage('webPush.purgeLog'),
  },
  share: {
    status: storage('share.status'),
    publish: storage('share.publish'),
    revoke: storage('share.revoke'),
    resolve: storage('share.resolve'),
    list: storage('share.list'),
    requireAttachment: storage('share.requireAttachment'),
    urlOf: () => err(new ShareUnavailableError()),
  },
  threadNote: { set: storage('threadNote.set'), list: storage('threadNote.list'), remove: storage('threadNote.remove') },
  threadDigest: {
    write: storage('threadDigest.write'),
    read: storage('threadDigest.read'),
    statusOf: storage('threadDigest.statusOf'),
    needing: storage('threadDigest.needing'),
    outline: storage('threadDigest.outline'),
    remove: storage('threadDigest.remove'),
  },
  question: { listOpen: storage('question.listOpen'), countOpen: storage('question.countOpen'), link: storage('question.link'), reopen: storage('question.reopen') },
  ogImage: { render: storage('ogImage.render') },
  // forBots never fails, so it answers as a board with no topic does.
  topic: { list: storage('topic.list'), forBots: () => okAsync([]), set: storage('topic.set'), end: storage('topic.end') },
  threadRules: { set: storage('threadRules.set') },
};
