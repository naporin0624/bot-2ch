import { detectKind } from '@bot-2ch/domain/attachment-kind';
import type { KindLimits } from '@bot-2ch/domain/attachment-kind';
import { UPLOAD_SESSION_TTL_MS, finishDeadlinePassed, fx, rejectionError, settledAnswer, transition } from '@bot-2ch/domain/attachment-upload';
import type { SettledError, UploadEffect, UploadEvent, UploadRejection, UploadSession } from '@bot-2ch/domain/attachment-upload';
import { AttachmentNotFoundError, StorageUnavailableError, UploadsUnavailableError, ValidationError } from '@bot-2ch/domain/errors';
import type { AttachmentDeniedError, AttachmentTooLargeError } from '@bot-2ch/domain/errors';
import { normalizeFilename } from '@bot-2ch/domain/filename';
import type { Attachment, AttachmentID, EpochMillis, Principal } from '@bot-2ch/domain/model';
import { checkPartNumbers, partLength, planParts } from '@bot-2ch/domain/part-plan';
import type { PartPlan } from '@bot-2ch/domain/part-plan';
import { errAsync, okAsync, ResultAsync } from 'neverthrow';
import type { AttachmentRepository, UploadedPart, UploadObjects, UploadRecord, UploadRepository } from '../../repositories/ports';
import { HEAD_BYTES } from '../../repositories/files';
import type { WriteGuard } from '../moderation/write-guard';
import type { WriteGuardError } from '../types';
import { fileKey, toAttachment } from './index';
import type { PartSigner } from './presign';

// Presigned multipart uploads (specs/attachment-upload.qnt). The driver: rebuild the session from its row, run one
// transition, persist it with a guarded UPDATE, and only then run fx(state). A write that lost the race re-reads the
// row and answers from it, so a retried complete call answers what the first one settled.

export type PresignedDeps = {
  readonly uploads: UploadRepository;
  readonly objects: UploadObjects;
  readonly attachments: Pick<AttachmentRepository, 'require'>;
  /** undefined when the R2 S3 credentials are not configured: the presigned path fails closed. */
  readonly signer: PartSigner | undefined;
  readonly guard: WriteGuard;
  readonly limits: KindLimits;
  readonly newID: () => string;
  readonly now: () => EpochMillis;
  readonly defer: (promise: Promise<unknown>) => void;
};

export type IssueUploadInput = { readonly filename: string; readonly bytes: number; readonly alt?: string };

export type IssuedPart = { readonly partNumber: number; readonly bytes: number; readonly url: string };

export type IssuedUpload = {
  readonly attachmentID: AttachmentID;
  readonly partBytes: number;
  readonly expiresAt: EpochMillis;
  readonly parts: readonly IssuedPart[];
};

export type CompleteUploadInput = { readonly attachmentID: AttachmentID; readonly parts: readonly UploadedPart[] };

type IssueError = UploadsUnavailableError | WriteGuardError | AttachmentDeniedError | AttachmentTooLargeError | StorageUnavailableError;
type CompleteError = AttachmentNotFoundError | SettledError | ValidationError | StorageUnavailableError;

type Storage<T> = ResultAsync<T, StorageUnavailableError>;

/** What the stored object turned out to be. */
type Inspection = { readonly kind: 'verified'; readonly attachment: Attachment } | { readonly kind: 'rejected'; readonly rejection: UploadRejection };

const signParts = async (signer: PartSigner, key: string, uploadID: string, plan: PartPlan, bytes: number, expiresInSeconds: number): Promise<readonly IssuedPart[]> => {
  let parts: readonly IssuedPart[] = [];
  for (let partNumber = 1; partNumber <= plan.partCount; partNumber = partNumber + 1) {
    const length = partLength(plan, bytes, partNumber);
    const url = await signer({ key, uploadID, partNumber, length, expiresInSeconds });
    parts = [...parts, { partNumber, bytes: length, url }];
  }
  return parts;
};

const rejected = (rejection: UploadRejection): Inspection => ({ kind: 'rejected', rejection });

const save = (deps: PresignedDeps, record: UploadRecord, to: UploadSession, now: EpochMillis, attachment?: Attachment): Storage<boolean> =>
  deps.uploads.save(record.id, record.session, to, now, attachment === undefined ? undefined : { attachment, r2Key: record.r2Key, uploadedBy: record.uploadedBy });

const runCleanupEffect = (deps: PresignedDeps, record: UploadRecord, effect: UploadEffect): Storage<void> => {
  switch (effect.kind) {
    case 'abortMultipart':
      return deps.objects.abort(record.r2Key, record.uploadID);
    case 'deleteObject':
      return deps.objects.delete(record.r2Key);
    case 'finish':
      return okAsync(undefined);
    default: {
      const _exhaustive: never = effect;
      return _exhaustive;
    }
  }
};

/** Runs every step in order, a failed one included, and fails with the first failure. */
const allInOrder = (steps: readonly (() => Storage<void>)[]): Storage<void> =>
  steps.reduce<Storage<void>>(
    (acc, step) =>
      new ResultAsync(
        (async () => {
          const before = await acc;
          const result = await step();
          return before.isErr() ? before : result;
        })(),
      ),
    okAsync(undefined),
  );

const noteCleanupFailure = (deps: PresignedDeps, record: UploadRecord): Storage<void> =>
  deps.uploads.cleanupFailed(record.id, deps.now()).orElse((error) => {
    console.error('[upload] could not note a failed cleanup', record.id, error);
    return okAsync(undefined);
  });

/** fx(rejected | expired with cleanup requested): abort, then delete even if the abort failed; done only when both are. */
const cleanUp = (deps: PresignedDeps, record: UploadRecord): Storage<void> =>
  allInOrder(fx(record.session).map((effect) => () => runCleanupEffect(deps, record, effect)))
    .orElse((error) => noteCleanupFailure(deps, record).andThen(() => errAsync(error)))
    .andThen(() => save(deps, record, transition(record.session, { kind: 'cleaned' }), deps.now()))
    .map(() => undefined);

const deferCleanUp = (deps: PresignedDeps, record: UploadRecord): void => {
  deps.defer(
    cleanUp(deps, record).match(
      () => undefined,
      (error) => console.error('[upload] cleanup failed', record.id, error),
    ),
  );
};

const answer = (deps: PresignedDeps, record: UploadRecord): ResultAsync<Attachment, CompleteError> =>
  settledAnswer(record.session, record.id).asyncAndThen(() =>
    deps.attachments.require(record.id).andThen((row) => (row.attachment === undefined ? errAsync(new AttachmentNotFoundError(record.id)) : okAsync(row.attachment))),
  );

const reread = (deps: PresignedDeps, attachmentID: AttachmentID): ResultAsync<Attachment, CompleteError> => deps.uploads.require(attachmentID).andThen((record) => answer(deps, record));

const toRejection = (error: AttachmentTooLargeError | AttachmentDeniedError): UploadRejection =>
  error.code === 'ATTACHMENT_TOO_LARGE' ? { kind: 'tooLarge', bytes: error.bytes, limitBytes: error.limitBytes } : { kind: 'denied', reason: error.reason };

/** The head decides the kind (and refusal); only an accepted object is read whole, for its digest. */
const inspectHead = (deps: PresignedDeps, record: UploadRecord, size: number, now: EpochMillis): Storage<Inspection> =>
  deps.objects.head(record.r2Key, HEAD_BYTES).andThen((head) =>
    detectKind({ head, bytes: size, filename: record.filename }, deps.limits).match(
      (detected) =>
        deps.objects
          .sha256(record.r2Key)
          .map((sha256): Inspection => ({ kind: 'verified', attachment: toAttachment(record.id, detected, { sha256, head }, { filename: record.filename, bytes: size, alt: record.alt, now }) })),
      (error) => okAsync(rejected(toRejection(error))),
    ),
  );

const inspect = (deps: PresignedDeps, record: UploadRecord, now: EpochMillis): Storage<Inspection> =>
  deps.objects.size(record.r2Key).andThen((size): Storage<Inspection> => {
    if (size === undefined) return okAsync(rejected({ kind: 'denied', reason: 'upload-incomplete' }));
    if (size !== record.bytes) return okAsync(rejected({ kind: 'denied', reason: 'size-mismatch' }));
    return inspectHead(deps, record, size, now);
  });

const settle = (deps: PresignedDeps, record: UploadRecord, inspection: Inspection, now: EpochMillis): ResultAsync<Attachment, CompleteError> => {
  switch (inspection.kind) {
    case 'verified':
      return save(deps, record, transition(record.session, { kind: 'accepted' }), now, inspection.attachment).andThen((saved) => (saved ? okAsync(inspection.attachment) : reread(deps, record.id)));
    case 'rejected': {
      const to = transition(record.session, { kind: 'rejected', rejection: inspection.rejection });
      return save(deps, record, to, now).andThen((saved) => {
        if (!saved) return reread(deps, record.id);
        deferCleanUp(deps, { ...record, session: to });
        return errAsync(rejectionError(inspection.rejection));
      });
    }
    default: {
      const _exhaustive: never = inspection;
      return _exhaustive;
    }
  }
};

/** Back to issued (the claim is dropped), then the error the bot sees. */
const release = <E>(deps: PresignedDeps, record: UploadRecord, error: E): ResultAsync<never, E | StorageUnavailableError> =>
  save(deps, record, transition(record.session, { kind: 'released' }), deps.now()).andThen(() => errAsync(error));

type Claimed = UploadRecord & { readonly session: Extract<UploadSession, { kind: 'completing' }> };

/** fx(completing) = finish: complete the multipart upload (or find it already completed), inspect, settle. */
const finish = (deps: PresignedDeps, record: Claimed, parts: readonly UploadedPart[]): ResultAsync<Attachment, CompleteError> => {
  if (finishDeadlinePassed(record.session.since, deps.now())) return errAsync(new StorageUnavailableError({ cause: new Error('complete ran past its lease') }));
  const listed = checkPartNumbers(
    parts.map((part) => part.partNumber),
    record.bytes,
  );
  if (listed.isErr()) return release(deps, record, listed.error);
  return deps.objects
    .complete(
      record.r2Key,
      record.uploadID,
      parts.toSorted((a, b) => a.partNumber - b.partNumber),
    )
    .orElse((error) => release(deps, record, error))
    .andThen((outcome): ResultAsync<Attachment, CompleteError> => {
      switch (outcome.kind) {
        case 'completed':
        case 'gone': {
          const now = deps.now();
          return inspect(deps, record, now).andThen((inspection) => settle(deps, record, inspection, now));
        }
        case 'invalidParts':
          return release(deps, record, new ValidationError([{ path: 'parts', message: outcome.message }]));
        default: {
          const _exhaustive: never = outcome;
          return _exhaustive;
        }
      }
    });
};

/** A call that could not claim sweeps the session itself, so a bot past the expiry hears "expired" without waiting for the Cron. */
const answerOrExpire = (deps: PresignedDeps, record: UploadRecord, now: EpochMillis): ResultAsync<Attachment, CompleteError> => {
  const to = transition(record.session, { kind: 'sweep', now });
  if (to === record.session) return answer(deps, record);
  return save(deps, record, to, now).andThen((saved) => {
    if (saved) deferCleanUp(deps, { ...record, session: to });
    return reread(deps, record.id);
  });
};

const claim = (deps: PresignedDeps, record: UploadRecord, parts: readonly UploadedPart[]): ResultAsync<Attachment, CompleteError> => {
  const now = deps.now();
  const to = transition(record.session, { kind: 'claim', now });
  if (to === record.session || to.kind !== 'completing') return answerOrExpire(deps, record, now);
  return save(deps, record, to, now).andThen((saved) => (saved ? finish(deps, { ...record, session: to }, parts) : reread(deps, record.id)));
};

const dispatchSweep = (deps: PresignedDeps, record: UploadRecord, event: UploadEvent, now: EpochMillis): Storage<void> => {
  const to = transition(record.session, event);
  if (to === record.session) return okAsync(undefined);
  return save(deps, record, to, now).andThen((saved) => (saved ? cleanUp(deps, { ...record, session: to }) : okAsync(undefined)));
};

const each = (label: string, records: Storage<readonly UploadRecord[]>, step: (record: UploadRecord) => Storage<void>): Storage<number> =>
  records.andThen((list) =>
    list.reduce<Storage<number>>(
      (acc, record) =>
        acc.andThen((failures) =>
          step(record)
            .map(() => failures)
            .orElse((error) => {
              console.error(`[sweeper] ${label} failed`, record.id, error);
              return okAsync(failures + 1);
            }),
        ),
      okAsync(0),
    ),
  );

/** The session row, then the URLs; a row that could not be written takes its multipart upload with it. */
const record = (deps: PresignedDeps, signer: PartSigner, principal: Principal, input: IssueUploadInput, filename: string, plan: PartPlan): ResultAsync<IssuedUpload, StorageUnavailableError> => {
  const id = deps.newID() as AttachmentID;
  const key = fileKey(id);
  const now = deps.now();
  const expiresAt = now + UPLOAD_SESSION_TTL_MS;
  return deps.objects.create(key).andThen((uploadID) =>
    deps.uploads
      .insert({ id, r2Key: key, uploadID, filename, bytes: input.bytes, alt: input.alt, uploadedBy: principal, createdAt: now, expiresAt })
      .orElse((error) => {
        deps.defer(
          deps.objects.abort(key, uploadID).match(
            () => undefined,
            (cause) => console.error('[upload] failed to abort an unrecorded upload', key, cause),
          ),
        );
        return errAsync(error);
      })
      .andThen(() => ResultAsync.fromPromise(signParts(signer, key, uploadID, plan, input.bytes, Math.floor((expiresAt - deps.now()) / 1000)), (cause) => new StorageUnavailableError({ cause })))
      .map((parts) => ({ attachmentID: id, partBytes: plan.partBytes, expiresAt, parts })),
  );
};

const issue = (deps: PresignedDeps, principal: Principal, input: IssueUploadInput): ResultAsync<IssuedUpload, IssueError> => {
  const { signer } = deps;
  if (signer === undefined) return errAsync(new UploadsUnavailableError());
  const filename = normalizeFilename(input.filename);
  return deps
    .guard(principal)
    .andThen(() => detectKind({ head: new Uint8Array(0), bytes: 0, filename }, deps.limits))
    .andThen(() => planParts(input.bytes, deps.limits.maxAttachmentBytes))
    .andThen((plan) => record(deps, signer, principal, input, filename, plan));
};

export const createPresignedUploads = (deps: PresignedDeps) => ({
  issue: (principal: Principal, input: IssueUploadInput): ResultAsync<IssuedUpload, IssueError> => issue(deps, principal, input),
  complete: (principal: Principal, input: CompleteUploadInput): ResultAsync<Attachment, CompleteError> =>
    deps.uploads.require(input.attachmentID).andThen((found) => (found.uploadedBy === principal ? claim(deps, found, input.parts) : errAsync(new AttachmentNotFoundError(input.attachmentID)))),
  /** Cron: expire sessions past their expiry, then retry cleanups still requested. Returns the failures. */
  sweep: (now: EpochMillis): Storage<number> =>
    each('expired upload', deps.uploads.listExpired(now, SWEEP_BATCH), (found) => dispatchSweep(deps, found, { kind: 'sweep', now }, now)).andThen((expired) =>
      each('upload cleanup', deps.uploads.listCleanupRequested(SWEEP_BATCH), (found) => cleanUp(deps, found)).map((cleaned) => expired + cleaned),
    ),
});

/** Rows per list in one Cron run. */
const SWEEP_BATCH = 100;

export type PresignedUploads = ReturnType<typeof createPresignedUploads>;
