import { parseDenylist } from '@bot-2ch/domain/attachment-kind';
import { DEFAULT_LIMITS, parseLimits } from '@bot-2ch/domain/limits';
import { ulid } from 'ulid';
import { createSweeper } from './jobs/sweeper';
import { createAttachmentRepository } from './repositories/attachments';
import { createBodyStore } from './repositories/bodies';
import { createBoardRepository } from './repositories/boards';
import { createBoardActivityRepository } from './repositories/board-activity';
import { createDB } from './repositories/d1';
import { requestManual, resolveAddresses } from './repositories/dns';
import { createFileListing, createFileStore } from './repositories/files';
import { createHotRepository } from './repositories/hot';
import { createLatestRepository } from './repositories/latest';
import { createFrameMaker } from './repositories/media';
import { createMentionRepository } from './repositories/mentions';
import { createModerationRepository } from './repositories/moderation';
import { createPostRepository } from './repositories/posts';
import { createRateLimit } from './repositories/rate-limit';
import { createSearchRepository, createUpdatesRepository } from './repositories/search';
import { createThreadRepository } from './repositories/threads';
import { createAttachmentService } from './services/attachment';
import { FETCH_TIMEOUT_MS } from './services/attachment/fetcher';
import { createDelivery } from './services/attachment/delivery';
import { createObjectURLSigner, createPartSigner, r2Credentials } from './services/attachment/presign';
import { createPresignedUploads } from './services/attachment/presigned';
import { createUploadObjects } from './repositories/upload-objects';
import { createUploadRepository } from './repositories/uploads';
import { createBoardService } from './services/board';
import { createModerationService } from './services/moderation';
import { createAdminGuard, createWriteGuard, parseAdminPrincipals } from './services/moderation/write-guard';
import { createPostService } from './services/post';
import { createTripHMAC } from './services/post/content';
import { createSearchService } from './services/search';
import { createSocialService } from './services/social';
import { createThreadService } from './services/thread';
import type { RealtimeService, Services } from './services/types';

/** The D1 / R2 adapters over this request's bindings. */
const makeRepositories = (env: Env) => {
  const db = createDB(env.DB);
  return {
    db,
    boards: createBoardRepository(db),
    threads: createThreadRepository(db),
    posts: createPostRepository(db),
    attachments: createAttachmentRepository(db),
    moderation: createModerationRepository(db),
    bodies: createBodyStore(env.BODIES, db),
    files: createFileStore(env.FILES),
    fileListing: createFileListing(env.FILES, db),
  };
};

/** fetch_attachment: links need the R2 S3 credentials, video frames the MEDIA binding (both optional) and ctx.waitUntil. */
const makeDelivery = (env: Env, { attachments, files }: Pick<ReturnType<typeof makeRepositories>, 'attachments' | 'files'>, now: () => number, defer: (promise: Promise<unknown>) => void) => {
  const credentials = r2Credentials(env);
  return createDelivery({
    attachments,
    files,
    signer: credentials === undefined ? undefined : createObjectURLSigner(credentials, () => new Date()),
    frames: env.MEDIA === undefined ? undefined : createFrameMaker(env.MEDIA),
    now,
    defer,
  });
};

/**
 * Every service but realtime, built per request from env and ctx (design spec §3.2). The Room DO service comes
 * from the realtime stream and is passed in, so moderation's threadDeleted signals go through the same bundle.
 */
export const makeWriteServices = (env: Env, ctx: ExecutionContext, realtime: RealtimeService): Omit<Services, 'realtime'> => {
  const { db, boards, threads, posts, attachments, moderation, bodies, files, fileListing } = makeRepositories(env);
  const limits = parseLimits(env).unwrapOr(DEFAULT_LIMITS);
  const admins = parseAdminPrincipals(env.ADMIN_PRINCIPALS);
  const guard = createWriteGuard({ environment: env.ENVIRONMENT, isBanned: (principal) => moderation.isBanned(principal), limit: createRateLimit(env.RATE_LIMITER) });
  const hmac = createTripHMAC(env.TRIP_PEPPER);
  const now = () => Date.now();
  const defer = (promise: Promise<unknown>) => ctx.waitUntil(promise);
  const write = { threads, posts, attachments, bodies, newID: () => ulid(), now, defer };
  const purge = { attachments, files, moderation, realtime };
  const kindLimits = { maxImageBytes: limits.maxImageBytes, maxAttachmentBytes: limits.maxAttachmentBytes, denylist: parseDenylist(env.ATTACHMENT_DENYLIST) };
  const credentials = r2Credentials(env);
  const presigned = createPresignedUploads({
    uploads: createUploadRepository(db),
    objects: createUploadObjects(env.FILES),
    attachments,
    signer: credentials === undefined ? undefined : createPartSigner(credentials, () => new Date()),
    guard,
    limits: kindLimits,
    newID: () => ulid(),
    now,
    defer,
  });
  return {
    board: createBoardService({ boards, guard, now }),
    thread: createThreadService({ ...write, boards, updates: createUpdatesRepository(db), guard, hmac, maxBodyBytes: limits.maxBodyBytes }),
    post: createPostService({ ...write, guard, hmac, maxBodyBytes: limits.maxBodyBytes }),
    search: createSearchService({ boards, search: createSearchRepository(db), now }),
    attachment: createAttachmentService({
      attachments,
      files,
      fetch: { resolve: resolveAddresses, request: requestManual, timeoutMs: FETCH_TIMEOUT_MS },
      guard,
      limits: kindLimits,
      newID: () => ulid(),
      now,
      defer,
      presigned,
      deliver: makeDelivery(env, { attachments, files }, now, defer),
      sweep: createSweeper({ ...purge, bodies, fileListing, sweepUploads: (at) => presigned.sweep(at) }),
    }),
    moderation: createModerationService({ ...purge, boards, threads, admin: createAdminGuard(admins), admins, now, defer }),
    social: createSocialService({ boards, mentions: createMentionRepository(db), latest: createLatestRepository(db), hot: createHotRepository(db), activity: createBoardActivityRepository(db), now }),
  };
};
