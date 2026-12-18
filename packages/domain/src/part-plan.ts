import { err, ok } from 'neverthrow';
import type { Result } from 'neverthrow';
import { AttachmentTooLargeError } from './errors';

// How a presigned upload is cut into S3 UploadPart requests. R2: every part but the last is the same size and at
// least 5 MiB, and an upload has at most 10,000 parts.

const MiB = 1024 * 1024;

export const MIN_PART_BYTES = 5 * MiB;
/** Parts are 8 MiB unless that would need more than MAX_UPLOAD_PARTS. */
export const PART_BYTES = 8 * MiB;
export const MAX_UPLOAD_PARTS = 10_000;

export type PartPlan = { readonly partBytes: number; readonly partCount: number };

export const planParts = (bytes: number, limitBytes: number): Result<PartPlan, AttachmentTooLargeError> => {
  if (bytes > limitBytes) return err(new AttachmentTooLargeError(bytes, limitBytes));
  const partBytes = Math.max(PART_BYTES, Math.ceil(bytes / MAX_UPLOAD_PARTS / MiB) * MiB);
  return ok({ partBytes, partCount: Math.ceil(bytes / partBytes) });
};

/** Bytes of part `partNumber` (1-based); the last part holds the rest. */
export const partLength = (plan: PartPlan, bytes: number, partNumber: number): number => (partNumber < plan.partCount ? plan.partBytes : bytes - plan.partBytes * (plan.partCount - 1));
