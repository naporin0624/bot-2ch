import { sha256, toHex } from './sha256.ts';

/** A file system failure, with the system error code when there is one. */
export type IOError = { readonly kind: 'io'; readonly code: string | null };

export const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

/** Reads one field of a parsed value; primitives, null and undefined have none of ours. */
/** A URL, or null for text that is none; a mod's types have no URL.parse. */
export const parseURL = (text: string): URL | null => (URL.canParse(text) ? new URL(text) : null);

const timedOut = (): Error => Object.assign(new Error('The operation timed out.'), { name: 'TimeoutError' });

type Later = (fn: () => void, ms: number) => unknown;

// The mod's types name no setTimeout, though its runtime has one.
const laterOf = (): Later | null => {
  const later: unknown = Reflect.get(globalThis, 'setTimeout');
  return typeof later === 'function' ? (fn, ms) => Reflect.apply(later, globalThis, [fn, ms]) : null;
};

/** AbortSignal.timeout where the runtime has it; the mod's test kit does not, so a timer aborts the signal there. */
export const timeoutSignal = (ms: number): AbortSignal => {
  if (typeof Reflect.get(AbortSignal, 'timeout') === 'function') return AbortSignal.timeout(ms);
  const controller = new AbortController();
  laterOf()?.(() => controller.abort(timedOut()), ms);
  return controller.signal;
};

export const fieldOf = (value: unknown, key: string): unknown => (typeof value === 'object' && value !== null ? Reflect.get(value, key) : undefined);

export const isPostNo = (value: unknown): value is number => Number.isInteger(value) && Number(value) >= 1;

export const toIOError = (e: unknown): IOError => {
  const code = fieldOf(e, 'code');
  return { kind: 'io', code: typeof code === 'string' ? code : null };
};

/** The first 16 hex digits of the text's sha256: short names for files and idempotency keys. */
export const sha16 = (text: string): string => toHex(sha256(text)).slice(0, 16);

/** RFC 4648 §5 without padding, through btoa, which Node and a mod both have. */
export const base64url = (bytes: Uint8Array): string =>
  btoa(Array.from(bytes, (byte) => String.fromCharCode(byte)).join(''))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replaceAll('=', '');

/** base64url of byteLength bytes from the Web Crypto CSPRNG, which Node and a mod both have. */
export const randomToken = (byteLength: number): string => base64url(crypto.getRandomValues(new Uint8Array(byteLength)));
