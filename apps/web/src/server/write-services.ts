import { parseDenylist } from '@bot-2ch/domain/attachment-kind';
import type { Principal } from '@bot-2ch/domain/model';
import { ulid } from 'ulid';
import { createSweeper } from './jobs/sweeper';
import type { SweeperDeps } from './jobs/sweeper';
import { limitsOrDefault } from './limits';
import { createAttachmentRepository } from './repositories/attachments';
import { createBodyStore } from './repositories/bodies';
import { createBoardRepository } from './repositories/boards';
import { createEmbeddingRepository } from './repositories/embeddings';
import { createSemanticIndex } from './repositories/semantic-index';
import { createBoardActivityRepository } from './repositories/board-activity';
import { createCountRepository } from './repositories/counts';
import { createDB, fromStorage } from './repositories/d1';
import type { DB } from './repositories/d1';
import type { BodyStore } from './repositories/ports';
import { requestManual, resolveAddresses } from './repositories/dns';
import { createFileListing, createFileStore } from './repositories/files';
import { createHotRepository } from './repositories/hot';
import { createLatestRepository } from './repositories/latest';
import { createFrameMaker } from './repositories/media';
import { createMentionRepository } from './repositories/mentions';
import { createModerationRepository } from './repositories/moderation';
import { createPostRepository } from './repositories/posts';
import { createReplyRepository } from './repositories/replies';
import { createPushNotificationRepository, createPushSubscriptionRepository } from './repositories/push';
import { createOGImageCache } from './repositories/og-cache';
import { createSliceLoader, FONT_SLICES } from './repositories/og-fonts';
import { createRateLimit } from './repositories/rate-limit';
import { createSearchRepository, createUpdatesRepository } from './repositories/search';
import { createShareRepository } from './repositories/shares';
import { createSharedAnswers } from './repositories/shared-answers';
import { createThreadDigestRepository } from './repositories/thread-digests';
import { createThreadOutlineRepository } from './repositories/thread-outline';
import { createQuestionRepository } from './repositories/questions';
import { createThreadNoteRepository } from './repositories/thread-notes';
import { createThreadRulesRepository } from './repositories/thread-rules';
import { createTopicRepository } from './repositories/thread-topics';
import { createBodyArchiveRepository } from './repositories/body-archive';
import { createTextErasureRepository } from './repositories/text-erasure';
import { createThreadRepository } from './repositories/threads';
import { createAttachmentService } from './services/attachment';
import { FETCH_TIMEOUT_MS } from './services/attachment/fetcher';
import { createDelivery } from './services/attachment/delivery';
import { createObjectURLSigner, createPartSigner, r2Credentials } from './services/attachment/presign';
import { createPresignedUploads } from './services/attachment/presigned';
import type { PresignedDeps } from './services/attachment/presigned';
import { createUploadObjects } from './repositories/upload-objects';
import { createUploadRepository } from './repositories/uploads';
import { createBoardService } from './services/board';
import type { BoardServiceDeps } from './services/board';
import { createEmbeddingService } from './services/embedding';
import { createModerationService } from './services/moderation';
import { createAdminGuard, createBanGuard, createRateGuard, createWriteGuard, parseAdminPrincipals } from './services/moderation/write-guard';
import { createOGImageService } from './services/og-image';
import type { OGImageDeps } from './services/og-image';
import { createPostService } from './services/post';
import { createPushService } from './services/push';
import type { PushServiceDeps } from './services/push';
import { deliverNotification } from './services/push/deliver';
import { pushKeysOf, pushSecretsOf } from './services/push/keys';
import { isP256Point } from './services/push/point';
import type { WriteDeps } from './services/post/writer';
import { createTripHMAC } from './services/post/content';
import { createSearchService } from './services/search';
import { createShareService, shareHostOf } from './services/share';
import type { ShareServiceDeps } from './services/share';
import { createQuestionService } from './services/question';
import { createSharedCounts } from './services/shared-counts';
import type { SharedCountsDeps } from './services/shared-counts';
import { createSocialService } from './services/social';
import { createThreadDigestService } from './services/thread-digest';
import { createThreadNoteService } from './services/thread-note';
import { createThreadService } from './services/thread';
import { createThreadRulesService } from './services/thread-rules';
import { createTopicService } from './services/topic';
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

/** Semantic search needs both bindings; a deployment without an index has neither. */
const semanticIndexOf = (env: Env) => (env.AI === undefined || env.VECTORIZE === undefined ? undefined : createSemanticIndex(env.AI, env.VECTORIZE));

/** The Web Push service; its VAPID keys are optional secrets (docs/superpowers/specs/2026-12-20-pwa-webpush-design.md §7). */
const makePushService = (env: Env, db: ReturnType<typeof makeRepositories>['db'], deps: Pick<PushServiceDeps, 'threads' | 'boards' | 'posts' | 'guard' | 'rateGuard' | 'now' | 'defer'>) =>
  createPushService({
    ...deps,
    keys: pushKeysOf(pushSecretsOf(env)),
    subscriptions: createPushSubscriptionRepository(db),
    notifications: createPushNotificationRepository(db),
    newID: () => ulid(),
    send: async (request) => fetch(request),
    deliver: deliverNotification,
    // oxlint-disable-next-line no-console -- the delivery summary is an info line for Workers Logs, not a warning
    log: (entry) => console.log(JSON.stringify(entry)),
    isCurvePoint: isP256Point,
  });

/** Public links of threads; SHARE_HOST is optional (unset answers SHARE_UNAVAILABLE). */
const makeShareService = (env: Env, db: ReturnType<typeof makeRepositories>['db'], deps: Pick<ShareServiceDeps, 'threads' | 'boards' | 'guard' | 'now'>) =>
  createShareService({ ...deps, shareHost: shareHostOf(env), shares: createShareRepository(db), randomBytes: (length) => crypto.getRandomValues(new Uint8Array(length)) });

/** Large uploads as presigned R2 parts; the S3 credentials are optional. */
const makePresignedUploads = (env: Env, db: ReturnType<typeof makeRepositories>['db'], deps: Pick<PresignedDeps, 'attachments' | 'guard' | 'banGuard' | 'limits' | 'quota' | 'now' | 'defer'>) => {
  const credentials = r2Credentials(env);
  return createPresignedUploads({
    ...deps,
    uploads: createUploadRepository(db),
    objects: createUploadObjects(env.FILES),
    signer: credentials === undefined ? undefined : createPartSigner(credentials, () => new Date()),
    newID: () => ulid(),
  });
};

/** Loads the WASM on the first render of an isolate: Node tests and every other request go without it. */
const drawLazily: OGImageDeps['draw'] = (card, fonts) => {
  const draw = async () => {
    const { drawCard } = await import('./repositories/og-draw');
    return drawCard(card, fonts);
  };
  return fromStorage(draw());
};

const makeOGImageService = (env: Env, defer: OGImageDeps['defer']) =>
  createOGImageService({ slices: FONT_SLICES, loadSlice: createSliceLoader(env.ASSETS), draw: drawLazily, cache: createOGImageCache(async () => caches.open('og-image')), defer });

/** The services that count posts and threads, over one shared count (services/shared-counts). */
const makeCountingServices = (db: DB, { defer, ...deps }: Pick<BoardServiceDeps, 'boards' | 'guard' | 'now'> & Pick<SharedCountsDeps, 'defer'>) => {
  const answers = createSharedAnswers(async () => caches.open('shared-answers'));
  const counts = createSharedCounts({ counts: createCountRepository(db), answers, now: deps.now, defer });
  return {
    board: createBoardService({ ...deps, counts }),
    social: createSocialService({
      boards: deps.boards,
      mentions: createMentionRepository(db),
      latest: createLatestRepository(db),
      hot: createHotRepository(db),
      activity: createBoardActivityRepository(db),
      counts,
      now: deps.now,
    }),
  };
};

/** What the share host needs beyond the board's own services. */
const makeShareServices = (
  env: Env,
  db: ReturnType<typeof makeRepositories>['db'],
  { defer, ...deps }: Pick<ShareServiceDeps, 'threads' | 'boards' | 'guard' | 'now'> & Pick<OGImageDeps, 'defer'>,
) => ({
  share: makeShareService(env, db, deps),
  ogImage: makeOGImageService(env, defer),
});

/** Embeds after a write without holding the writer up; without an index there is nothing to put off. */
const makeEmbedding = (env: Env, db: DB, bodies: BodyStore, defer: WriteDeps['defer']) => {
  const index = semanticIndexOf(env);
  const embedding = createEmbeddingService({ index, rows: createEmbeddingRepository(db), bodies });
  const embedAfterResponse: WriteDeps['embedLater'] = (post) =>
    defer(
      embedding.embedPost(post, Date.now()).match(
        () => undefined,
        (error) => console.error('[embedding] left to the cron', post.threadID, post.no, error),
      ),
    );
  return { index, embedding, embedLater: index === undefined ? () => undefined : embedAfterResponse };
};

const makeSweeper = (db: DB, deps: Omit<SweeperDeps, 'erasures' | 'archive' | 'newID'>) =>
  createSweeper({ ...deps, erasures: createTextErasureRepository(db), archive: createBodyArchiveRepository(db), newID: () => ulid() });

const digestRepositories = (db: DB) => ({ digests: createThreadDigestRepository(db), outlines: createThreadOutlineRepository(db) });

/**
 * Every service but realtime, built per request from env and ctx (design spec §3.2). The Room DO service comes
 * from the realtime stream and is passed in, so moderation's threadDeleted signals go through the same bundle.
 */
export const makeWriteServices = (env: Env, ctx: ExecutionContext, realtime: RealtimeService): Omit<Services, 'realtime'> => {
  const { db, boards, threads, posts, attachments, moderation, bodies, files, fileListing } = makeRepositories(env);
  // oxlint-disable-next-line no-console -- a malformed limit var is an operator error for Workers Logs; the defaults keep the board up
  const limits = limitsOrDefault(env, (names) => console.error('[limits] malformed vars, using the defaults:', names.join(', ')));
  const admins = parseAdminPrincipals(env.ADMIN_PRINCIPALS);
  const guardDeps = { environment: env.ENVIRONMENT, isBanned: (principal: Principal) => moderation.isBanned(principal), limit: createRateLimit(env.RATE_LIMITER) };
  const guard = createWriteGuard(guardDeps);
  const hmac = createTripHMAC(env.TRIP_PEPPER);
  const now = () => Date.now();
  const defer = (promise: Promise<unknown>) => ctx.waitUntil(promise);
  const { index, embedding, embedLater } = makeEmbedding(env, db, bodies, defer);
  const quota = { quotaBytes: limits.storageQuotaBytes };
  const write = { threads, posts, attachments, bodies, quota, newID: () => ulid(), now, defer, embedLater };
  const purge = { attachments, files, moderation, realtime };
  const kindLimits = { maxImageBytes: limits.maxImageBytes, maxAttachmentBytes: limits.maxAttachmentBytes, denylist: parseDenylist(env.ATTACHMENT_DENYLIST) };
  const presigned = makePresignedUploads(env, db, { attachments, guard, banGuard: createBanGuard(guardDeps), limits: kindLimits, quota, now, defer });
  return {
    ...makeCountingServices(db, { boards, guard, now, defer }),
    thread: createThreadService({ ...write, boards, updates: createUpdatesRepository(db), outlines: createThreadOutlineRepository(db), guard, hmac, maxBodyBytes: limits.maxBodyBytes }),
    post: createPostService({ ...write, replies: createReplyRepository(db), guard, hmac, maxBodyBytes: limits.maxBodyBytes }),
    search: createSearchService({ boards, search: createSearchRepository(db), index, now }),
    embedding,
    attachment: createAttachmentService({
      attachments,
      files,
      fetch: { resolve: resolveAddresses, request: requestManual, timeoutMs: FETCH_TIMEOUT_MS },
      guard,
      limits: kindLimits,
      quota,
      newID: () => ulid(),
      now,
      defer,
      presigned,
      deliver: makeDelivery(env, { attachments, files }, now, defer),
      sweep: makeSweeper(db, { ...purge, bodies, fileListing, sweepUploads: (at, deadline) => presigned.sweep(at, deadline), clock: now }),
    }),
    moderation: createModerationService({ ...purge, boards, threads, admin: createAdminGuard(admins), admins, now, defer }),
    webPush: makePushService(env, db, { threads, boards, posts, guard, rateGuard: createRateGuard(guardDeps), now, defer }),
    threadNote: createThreadNoteService({ notes: createThreadNoteRepository(db), threads, boards, guard, hmac, now }),
    threadDigest: createThreadDigestService({ ...digestRepositories(db), threads, boards, guard, admin: createAdminGuard(admins), hmac, now }),
    question: createQuestionService({ questions: createQuestionRepository(db), threads, boards, guard, hmac, now }),
    topic: createTopicService({ topics: createTopicRepository(db), threads, boards, admin: createAdminGuard(admins), now }),
    threadRules: createThreadRulesService({ rules: createThreadRulesRepository(db), threads, boards, admin: createAdminGuard(admins) }),
    ...makeShareServices(env, db, { threads, boards, guard, now, defer }),
  };
};
