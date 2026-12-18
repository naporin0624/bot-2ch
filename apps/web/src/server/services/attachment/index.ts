import { detectKind } from '@bot-2ch/domain/attachment-kind';
import type { DetectedKind, KindLimits } from '@bot-2ch/domain/attachment-kind';
import { AttachmentNotFoundError, AttachmentTooLargeError, ValidationError } from '@bot-2ch/domain/errors';
import type { AttachmentDeniedError, StorageUnavailableError } from '@bot-2ch/domain/errors';
import { normalizeFilename } from '@bot-2ch/domain/filename';
import { ATTACHMENT_TTL_MS } from '@bot-2ch/domain/limits';
import type { Attachment, AttachmentID, EpochMillis, Principal } from '@bot-2ch/domain/model';
import { err, errAsync, ok, okAsync } from 'neverthrow';
import type { Result, ResultAsync } from 'neverthrow';
import type { AttachmentRepository, FileStore, StoredObject } from '../../repositories/ports';
import type { WriteGuard } from '../moderation/write-guard';
import type { AttachmentService, AttachmentSource, UploadAttachmentInput } from '../types';
import { fetchAttachment, streamOf } from './fetcher';
import type { FetchedBody, FetchPorts } from './fetcher';
import { imageSize } from './image-size';

export type AttachmentServiceDeps = {
  readonly attachments: AttachmentRepository;
  readonly files: FileStore;
  readonly fetch: FetchPorts;
  readonly guard: WriteGuard;
  readonly limits: KindLimits;
  readonly newID: () => string;
  readonly now: () => EpochMillis;
  readonly defer: (promise: Promise<unknown>) => void;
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
      return decodeBase64(source.data).asyncAndThen((bytes) => okAsync({ body: streamOf([bytes]), length: bytes.length }));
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
  upload: { readonly filename: string; readonly bytes: number; readonly alt?: string; readonly now: EpochMillis },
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
  if (detected.kind === 'file') return { ...base, kind: 'file' };
  const size = imageSize(detected.mime, stored.head);
  return size === undefined ? { ...base, kind: 'file' } : { ...base, kind: 'image', ...size, alt: upload.alt ?? null };
};

const store = (deps: AttachmentServiceDeps, principal: Principal, input: UploadAttachmentInput, filename: string, fetched: FetchedBody): ResultAsync<Attachment, UploadError> => {
  const id = deps.newID() as AttachmentID;
  const key = fileKey(id);
  const now = deps.now();
  return deps.files.put(key, fetched.body, fetched.length, 'application/octet-stream').andThen((stored) =>
    detectKind({ head: stored.head, bytes: fetched.length, filename }, deps.limits)
      .map((detected) => toAttachment(id, detected, stored, { filename, bytes: fetched.length, now, ...(input.alt === undefined ? {} : { alt: input.alt }) }))
      .asyncAndThen((attachment) => deps.attachments.insert({ attachment, r2Key: key, uploadedBy: principal }).map(() => attachment))
      .mapErr((error) => {
        // The object has no row: nothing else would ever delete it.
        deps.defer(
          deps.files.delete(key).match(
            () => undefined,
            (cause) => console.error('[attachment] failed to delete a refused upload', key, cause),
          ),
        );
        return error;
      }),
  );
};

const requireLive = (
  deps: AttachmentServiceDeps,
  attachmentID: AttachmentID,
): ResultAsync<{ readonly attachment: Attachment; readonly key: string }, AttachmentNotFoundError | StorageUnavailableError> =>
  deps.attachments
    .require(attachmentID)
    .andThen((record) => (record.attachment === undefined ? errAsync(new AttachmentNotFoundError(attachmentID)) : okAsync({ attachment: record.attachment, key: record.r2Key })));

export const createAttachmentService = (deps: AttachmentServiceDeps): AttachmentService => ({
  upload: (principal, input) => {
    const filename = normalizeFilename(input.filename);
    return deps
      .guard(principal)
      .andThen(() => checkName(filename, deps.limits))
      .andThen(() => acquire(input.source, deps))
      .andThen((fetched) => (fetched.length > deps.limits.maxAttachmentBytes ? errAsync(new AttachmentTooLargeError(fetched.length, deps.limits.maxAttachmentBytes)) : okAsync(fetched)))
      .andThen((fetched) => store(deps, principal, input, filename, fetched));
  },
  get: (attachmentID) => requireLive(deps, attachmentID).map(({ attachment }) => attachment),
  open: (attachmentID) => requireLive(deps, attachmentID).andThen(({ attachment, key }) => deps.files.get(key).map((body) => ({ attachment, body }))),
  sweepExpired: (now) => deps.sweep(now),
});
