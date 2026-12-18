// Connection caps for the Room DO (design spec §2.3; specs/admission.qnt). The per-client count is per room: it
// comes from ctx.getWebSockets(roomTag(header)) of the room the socket joins. The client is the verified Access
// principal (rateLimitKey('ws', …)), which the service hands to the DO in an internal header it always overwrites.

export const MAX_ROOM_CONNECTIONS = 1000;
export const MAX_CLIENT_CONNECTIONS = 8;
/** Retry-After for a refused connection; the client's backoff decides the real delay. */
export const ADMISSION_RETRY_AFTER_MS = 30_000;
/** The runtime's limit on one hibernation tag. */
export const MAX_TAG_LENGTH = 256;
export const ROOM_TAG_HEADER = 'x-bot2ch-room-tag';
/** The shared tag of a request that reached the room without one: capped together, never uncapped. */
export const UNVERIFIED_TAG = 'ws:unverified';

export type Admission = 'accept' | 'tooMany';

export const admit = (counts: { readonly room: number; readonly fromClient: number }): Admission =>
  counts.room < MAX_ROOM_CONNECTIONS && counts.fromClient < MAX_CLIENT_CONNECTIONS ? 'accept' : 'tooMany';

/** The hibernation tag that counts one client's sockets. The service never sends one over the limit, so such a header joins the shared bucket. */
export const roomTag = (header: string | null): string => (header === null || header === '' || header.length > MAX_TAG_LENGTH ? UNVERIFIED_TAG : header);

const FIRST_PRINTABLE = 0x21;
const LAST_PRINTABLE = 0x7e;
const PERCENT = 0x25;

const headerSafeByte = (byte: number): string =>
  byte >= FIRST_PRINTABLE && byte <= LAST_PRINTABLE && byte !== PERCENT ? String.fromCodePoint(byte) : `%${byte.toString(16).toUpperCase().padStart(2, '0')}`;

/** A header value carries bytes: a non-ASCII principal (an internationalised email) goes as its percent-encoded UTF-8. */
const headerSafe = (key: string): string => Array.from(new TextEncoder().encode(key), headerSafeByte).join('');

const sha256Hex = async (text: string): Promise<string> => {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
};

/** A tag that fits the runtime limit without cutting it: a long key becomes its fixed-length hash, so two keys never share a tag. */
const tagFor = async (key: string): Promise<string> => {
  const encoded = headerSafe(key);
  return encoded.length <= MAX_TAG_LENGTH ? encoded : `ws:sha256:${await sha256Hex(encoded)}`;
};

/** The request for the room, carrying the client's key in place of any tag header the client sent. */
export const withRoomTag = async (request: Request, key: string): Promise<Request> => {
  const headers = new Headers(request.headers);
  headers.set(ROOM_TAG_HEADER, await tagFor(key));
  return new Request(request, { headers });
};
