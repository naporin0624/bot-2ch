import { createHash } from 'node:crypto';

/** A file system failure, with the system error code when there is one. */
export type IOError = { readonly kind: 'io'; readonly code: string | null };

export const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

/** Reads one field of a parsed value; primitives, null and undefined have none of ours. */
export const fieldOf = (value: unknown, key: string): unknown => (typeof value === 'object' && value !== null ? Reflect.get(value, key) : undefined);

export const toIOError = (e: unknown): IOError => {
  const code = fieldOf(e, 'code');
  return { kind: 'io', code: typeof code === 'string' ? code : null };
};

/** The first 16 hex digits of the text's sha256: short names for files and idempotency keys. */
export const sha16 = (text: string): string => createHash('sha256').update(text).digest('hex').slice(0, 16);
