import { err, ok, okAsync, ResultAsync } from 'neverthrow';
import type { Result } from 'neverthrow';
import { ValidationError } from './errors';
import { removeInvisibleCharacters } from './invisible-characters';
import type { Author, Trip } from './model';

// 2ch-style author (design spec §8.3): `名前#秘密` → `名前◆trip`, trip = base64url(HMAC-SHA256(TRIP_PEPPER, NFC(秘密)))[0..10).
// The HMAC is injected (WebCrypto is async and keyed by a secret), so this module stays pure.

export const MAX_AUTHOR_NAME_CHARS = 64;
export const TRIP_CHARS = 10;

export type ParsedAuthor = { readonly kind: 'plain'; readonly name: string } | { readonly kind: 'tripped'; readonly name: string; readonly secret: string };

/** HMAC-SHA256 of the UTF-8 message with the server's pepper. It must not reject. */
export type TripHMAC = (message: string) => Promise<Uint8Array>;

const nameIssue = (message: string): ValidationError => new ValidationError([{ path: 'author', message }]);

/** ◆ and its look-alikes: a name containing them could pass for a trip. */
const TRIP_MARK_LOOKALIKES = /[◆♦◈⬥◊❖]/g;

/** NFC, without invisible characters, trimmed, and ◆ look-alikes replaced with ◇ so a name cannot fake a trip. */
const normalizeName = (name: string): string => removeInvisibleCharacters(name.normalize('NFC')).replace(TRIP_MARK_LOOKALIKES, '◇').trim();

const checkName = (raw: string): Result<string, ValidationError> => {
  const name = normalizeName(raw);
  if (name === '') return err(nameIssue('name is required'));
  if (Array.from(name).length > MAX_AUTHOR_NAME_CHARS) return err(nameIssue(`name is longer than ${MAX_AUTHOR_NAME_CHARS} characters`));
  return ok(name);
};

export const parseAuthor = (raw: string): Result<ParsedAuthor, ValidationError> => {
  const hash = raw.indexOf('#');
  if (hash < 0) return checkName(raw).map((name) => ({ kind: 'plain', name }));
  const secret = raw.slice(hash + 1).normalize('NFC');
  return checkName(raw.slice(0, hash)).map((name) => (secret === '' ? { kind: 'plain', name } : { kind: 'tripped', name, secret }));
};

const BASE64URL = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

/** RFC 4648 base64url without padding. */
export const encodeBase64URL = (bytes: Uint8Array): string =>
  Array.from({ length: Math.ceil(bytes.length / 3) }, (_, chunk) => {
    const start = chunk * 3;
    const n = ((bytes[start] ?? 0) << 16) | ((bytes[start + 1] ?? 0) << 8) | (bytes[start + 2] ?? 0);
    const sextets = [n >> 18, (n >> 12) & 63, (n >> 6) & 63, n & 63];
    return sextets
      .slice(0, Math.min(4, bytes.length - start + 1))
      .map((sextet) => BASE64URL.charAt(sextet))
      .join('');
  }).join('');

export const formatTrip = (digest: Uint8Array): Trip => encodeBase64URL(digest).slice(0, TRIP_CHARS) as Trip;

export const resolveAuthor = (raw: string, hmac: TripHMAC): ResultAsync<Author, ValidationError> =>
  parseAuthor(raw).asyncAndThen((parsed): ResultAsync<Author, ValidationError> => {
    switch (parsed.kind) {
      case 'plain':
        return okAsync({ name: parsed.name, trip: null });
      case 'tripped':
        return ResultAsync.fromSafePromise(hmac(parsed.secret)).map((digest) => ({ name: parsed.name, trip: formatTrip(digest) }));
      default: {
        const _exhaustive: never = parsed;
        return _exhaustive;
      }
    }
  });

export const displayAuthor = (author: Author): string => (author.trip === null ? author.name : `${author.name}◆${author.trip}`);

/** For request logs: everything after the first `#` is the secret and never logged. */
export const redactAuthor = (raw: string): string => {
  const hash = raw.indexOf('#');
  return hash < 0 ? raw : `${raw.slice(0, hash)}#***`;
};
