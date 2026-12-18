import { MAX_BASE64_ATTACHMENT_BYTES } from '@bot-2ch/domain/limits';

// Byte limits from vars (design spec §5, §14). The domain validates the same values; this sizes bodyLimit.

export type Limits = {
  readonly maxBodyBytes: number;
  readonly maxImageBytes: number;
  readonly maxAttachmentBytes: number;
};

export const DEFAULT_LIMITS: Limits = { maxBodyBytes: 1_048_576, maxImageBytes: 52_428_800, maxAttachmentBytes: 52_428_800 };

/** upload_attachment's base64 path is for small files; larger ones go through `url`. The domain owns the value. */
export const BASE64_UPLOAD_MAX_BYTES = MAX_BASE64_ATTACHMENT_BYTES;

const JSON_OVERHEAD_BYTES = 65_536;

export const readByteLimit = (raw: string | undefined, fallback: number): number => {
  const trimmed = raw?.trim() ?? '';
  if (!/^\d+$/.test(trimmed)) return fallback;
  const value = Number(trimmed);
  return value > 0 ? value : fallback;
};

export const readLimits = (vars: Pick<Env, 'MAX_BODY_BYTES' | 'MAX_IMAGE_BYTES' | 'MAX_ATTACHMENT_BYTES'>): Limits => ({
  maxBodyBytes: readByteLimit(vars.MAX_BODY_BYTES, DEFAULT_LIMITS.maxBodyBytes),
  maxImageBytes: readByteLimit(vars.MAX_IMAGE_BYTES, DEFAULT_LIMITS.maxImageBytes),
  maxAttachmentBytes: readByteLimit(vars.MAX_ATTACHMENT_BYTES, DEFAULT_LIMITS.maxAttachmentBytes),
});

/** Largest `/mcp` request: one post body or one base64 upload, plus the JSON-RPC envelope. */
export const mcpBodyLimitBytes = (limits: Limits): number => limits.maxBodyBytes + Math.ceil((Math.min(limits.maxAttachmentBytes, BASE64_UPLOAD_MAX_BYTES) * 4) / 3) + JSON_OVERHEAD_BYTES;
