import { RealtimeUnavailableError, StorageUnavailableError } from '@bot-2ch/domain/errors';
import { errAsync } from 'neverthrow';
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
    updates: storage('thread.updates'),
  },
  post: { create: storage('post.create'), get: storage('post.get'), readChunk: storage('post.readChunk') },
  search: { search: storage('search.search') },
  realtime: { notify: realtime('realtime.notify'), connect: realtime('realtime.connect') },
  attachment: {
    upload: storage('attachment.upload'),
    issueUpload: storage('attachment.issueUpload'),
    completeUpload: storage('attachment.completeUpload'),
    get: storage('attachment.get'),
    open: storage('attachment.open'),
    deliver: storage('attachment.deliver'),
    sweepExpired: storage('attachment.sweepExpired'),
  },
  moderation: {
    deletePost: storage('moderation.deletePost'),
    deleteThread: storage('moderation.deleteThread'),
    deleteBoard: storage('moderation.deleteBoard'),
    banPrincipal: storage('moderation.banPrincipal'),
    isAdmin: () => false,
  },
  social: { mentions: storage('social.mentions'), latest: storage('social.latest'), hot: storage('social.hot'), boardActivity: storage('social.boardActivity') },
};
