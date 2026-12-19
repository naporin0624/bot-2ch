import { detectKind } from '@bot-2ch/domain/attachment-kind';
import type { DetectedKind, KindLimits } from '@bot-2ch/domain/attachment-kind';
import { AttachmentDeniedError, AttachmentNotFoundError, AttachmentTooLargeError, ValidationError } from '@bot-2ch/domain/errors';
import type { StorageUnavailableError } from '@bot-2ch/domain/errors';
import { normalizeFilename } from '@bot-2ch/domain/filename';
import { parseByteRange } from '@bot-2ch/domain/byte-range';
import type { ByteRange } from '@bot-2ch/domain/byte-range';
import { ATTACHMENT_TTL_MS } from '@bot-2ch/domain/limits';
import type { Attachment, AttachmentID, EpochMillis, Principal } from '@bot-2ch/domain/model';
import { err, errAsync, ok, okAsync } from 'neverthrow';
import type { Result, ResultAsync } from 'neverthrow';
import type { AttachmentRepository, FileStore, StoredObject } from '../../repositories/ports';
import type { WriteGuard } from '../moderation/write-guard';
import type { AttachmentContent, AttachmentService, AttachmentSource, RangeRequest, UploadAttachmentInput } from '../types';
import { fetchAttachment, streamOf } from './fetcher';
import { fx, transition } from './file-object';
import type { FetchedBody, FetchPorts } from './fetcher';
import { imageSize } from './image-size';
import { measure } from './measure';
import type { PresignedUploads } from './presigned';
import { videoSize } from './video-size';

export type AttachmentServiceDeps = {
  readonly attachments: AttachmentRepository;
  readonly files: FileStore;
  readonly fetch: FetchPorts;
  readonly guard: WriteGuard;
  readonly limits: KindLimits;
  readonly newID: () => string;
  readonly now: () => EpochMillis;
  readonly defer: (promise: Promise<unknown>) => void;
  /** Presigned multipart uploads (presigned.ts). */
  readonly presigned: Pick<PresignedUploads, 'issue' | 'complete'>;
  /** fetch_attachment: an attached image inline, anything else as a presigned GET URL (delivery.ts). */
  readonly deliver: AttachmentService['deliver'];
  /** The Cron sweep (jobs/sweeper). */
  readonly sweep: (now: EpochMillis) => ResultAsync<void, StorageUnavailableError>;
};

type UploadError = AttachmentTooLargeError | AttachmentDeniedError | ValidationError | StorageUnavailableError;

/** Attachment objects live under files/{id} in FILES. */
export const fileKey = (id: string): string => `files/${id}`;

export const decodeBase64 = (data: string): Result<Uint8Array, ValidationError> => {
  try {
    return ok(Uint8Array.from(atob(data), (char) => char.charCodeAt(0)));
  } catch {
    return err(new ValidationError([{ path: 'base64', message: 'must be base64' }]));
  }
};

/** A denylisted name is refused before any byte is fetched (the content is judged again after). */
const checkName = (filename: string, limits: KindLimits): Result<void, AttachmentDeniedError | AttachmentTooLargeError> =>
  detectKind({ head: new Uint8Array(0), bytes: 0, filename }, limits).map(() => undefined);

const acquire = (source: AttachmentSource, deps: AttachmentServiceDeps): ResultAsync<FetchedBody, UploadError> => {
  switch (source.kind) {
    case 'base64':
      return decodeBase64(source.data).asyncAndThen((bytes) => okAsync({ body: streamOf([bytes]), length: bytes.length, failed: () => false }));
    case 'url':
      return URL.canParse(source.url)
        ? fetchAttachment(new URL(source.url), deps.fetch, deps.limits.maxAttachmentBytes)
        : errAsync(new ValidationError([{ path: 'url', message: 'must be an https URL' }]));
    default: {
      const _exhaustive: never = source;
      return _exhaustive;
    }
  }
};

/** The stored attachment; an image whose size cannot be read is kept as a file of the same type. */
export const toAttachment = (
  id: AttachmentID,
  detected: DetectedKind,
  stored: StoredObject,
  upload: { readonly filename: string; readonly bytes: number; readonly alt: string | undefined; readonly now: EpochMillis },
): Attachment => {
  const base = {
    id,
    filename: upload.filename,
    mime: detected.mime,
    bytes: upload.bytes,
    sha256: stored.sha256,
    createdAt: upload.now,
    state: { kind: 'pending' as const, expiresAt: upload.now + ATTACHMENT_TTL_MS },
  };
  switch (detected.kind) {
    case 'file':
      return { ...base, kind: 'file' };
    case 'video': {
      const size = measure(videoSize)(detected.mime, stored.head);
      return { ...base, kind: 'video', width: size?.width ?? null, height: size?.height ?? null };
    }
    case 'image': {
      const size = measure(imageSize)(detected.mime, stored.head);
      return size === undefined ? { ...base, kind: 'file' } : { ...base, kind: 'image', ...size, alt: upload.alt ?? null };
    }
    default: {
      const _exhaustive: never = detected;
      return _exhaustive;
    }
  }
};

/** A refused upload has no row (file-object.ts: staged → refused): its fx deletes the object after the response. */
const deleteRefused = (deps: AttachmentServiceDeps, key: string): void => {
  for (const effect of fx(transition({ kind: 'staged' }, { kind: 'refused' }))) {
    switch (effect.kind) {
      case 'deleteObject':
        // A failed DELETE leaves an orphan for the Cron (fromListing after the grace).
        deps.defer(
          deps.files.delete(key).match(
            () => undefined,
            (cause) => console.error('[attachment] failed to delete a refused upload', key, cause),
          ),
        );
        break;
      default: {
        const _exhaustive: never = effect.kind;
        return _exhaustive;
      }
    }
  }
};

type Written = { readonly stored: StoredObject; readonly bytes: number };

/** A known length streams through FixedLengthStream; an unknown one goes part by part and is cut at the cap. */
const write = (deps: AttachmentServiceDeps, key: string, fetched: FetchedBody): ResultAsync<Written, UploadError> => {
  const maxBytes = deps.limits.maxAttachmentBytes;
  const written: ResultAsync<Written, UploadError> =
    fetched.length === undefined
      ? deps.files
          .putCapped(key, fetched.body, maxBytes, 'application/octet-stream')
          .andThen((put) => (put.kind === 'stored' ? okAsync({ stored: put.stored, bytes: put.bytes }) : errAsync(new AttachmentTooLargeError(put.bytes, maxBytes))))
      : deps.files.put(key, fetched.body, fetched.length, 'application/octet-stream').map((stored) => ({ stored, bytes: fetched.length ?? 0 }));
  return written
    .mapErr((error): UploadError => (fetched.failed() ? new AttachmentDeniedError('fetch-failed') : error))
    .andThen((done) => {
      // A source of unknown length that broke ends short instead of failing the put: what was stored is refused.
      if (!fetched.failed()) return okAsync(done);
      deleteRefused(deps, key);
      return errAsync(new AttachmentDeniedError('fetch-failed'));
    });
};

const store = (deps: AttachmentServiceDeps, principal: Principal, input: UploadAttachmentInput, filename: string, fetched: FetchedBody): ResultAsync<Attachment, UploadError> => {
  const id = deps.newID() as AttachmentID;
  const key = fileKey(id);
  const now = deps.now();
  return write(deps, key, fetched).andThen(({ stored, bytes }) =>
    detectKind({ head: stored.head, bytes, filename }, deps.limits)
      .mapErr((error) => {
        deleteRefused(deps, key);
        return error;
      })
      .map((detected) => toAttachment(id, detected, stored, { filename, bytes, now, alt: input.alt }))
      // A failed insert may still have committed: the object stays (an orphan costs storage, a lost one breaks the row).
      .asyncAndThen((attachment) => deps.attachments.insert({ attachment, r2Key: key, uploadedBy: principal }).map(() => attachment)),
  );
};

const requireLive = (
  deps: AttachmentServiceDeps,
  attachmentID: AttachmentID,
): ResultAsync<{ readonly attachment: Attachment; readonly key: string }, AttachmentNotFoundError | StorageUnavailableError> =>
  deps.attachments
    .require(attachmentID)
    .andThen((record) => (record.attachment === undefined ? errAsync(new AttachmentNotFoundError(attachmentID)) : okAsync({ attachment: record.attachment, key: record.r2Key })));

/** If-Range naming another version (or a date: there is no Last-Modified) asks for the whole object. */
const rangeOf = (request: RangeRequest, attachment: Attachment): ByteRange =>
  request.ifRange !== undefined && request.ifRange !== `"${attachment.sha256}"` ? { kind: 'full' } : parseByteRange(request.range, attachment.bytes);

const serve = (deps: AttachmentServiceDeps, attachment: Attachment, key: string, request: RangeRequest): ResultAsync<AttachmentContent, StorageUnavailableError> => {
  const range = rangeOf(request, attachment);
  switch (range.kind) {
    case 'full':
      return deps.files.get(key, undefined).map((body) => ({ kind: 'whole', attachment, body }));
    case 'partial': {
      const part = { offset: range.offset, length: range.length };
      return deps.files.get(key, part).map((body) => ({ kind: 'part', attachment, range: part, body }));
    }
    case 'unsatisfiable':
      return okAsync({ kind: 'unsatisfiable', attachment });
    default: {
      const _exhaustive: never = range;
      return _exhaustive;
    }
  }
};

export const createAttachmentService = (deps: AttachmentServiceDeps): AttachmentService => ({
  upload: (principal, input) => {
    const filename = normalizeFilename(input.filename);
    return deps
      .guard(principal)
      .andThen(() => checkName(filename, deps.limits))
      .andThen(() => acquire(input.source, deps))
      .andThen((fetched) => ((fetched.length ?? 0) > deps.limits.maxAttachmentBytes ? errAsync(new AttachmentTooLargeError(fetched.length ?? 0, deps.limits.maxAttachmentBytes)) : okAsync(fetched)))
      .andThen((fetched) => store(deps, principal, input, filename, fetched));
  },
  issueUpload: (principal, input) => deps.presigned.issue(principal, input),
  completeUpload: (principal, input) => deps.presigned.complete(principal, input),
  get: (attachmentID) => requireLive(deps, attachmentID).map(({ attachment }) => attachment),
  open: (attachmentID, request) => requireLive(deps, attachmentID).andThen(({ attachment, key }) => serve(deps, attachment, key, request)),
  deliver: (attachmentID) => deps.deliver(attachmentID),
  sweepExpired: (now) => deps.sweep(now),
});
