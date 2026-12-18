import { clientNetwork } from '@bot-2ch/domain/client-ip';

// Connection caps for the Room DO (design spec §2.3). The per-IP count is per room: it comes from
// ctx.getWebSockets(ipTag(ip)) of the room the socket joins.

export const MAX_ROOM_CONNECTIONS = 1000;
export const MAX_IP_CONNECTIONS = 8;
/** Retry-After for a refused connection; the client's backoff decides the real delay. */
export const ADMISSION_RETRY_AFTER_MS = 30_000;

export type Admission = 'accept' | 'tooMany';

export const admit = (counts: { readonly room: number; readonly fromIP: number }): Admission => (counts.room < MAX_ROOM_CONNECTIONS && counts.fromIP < MAX_IP_CONNECTIONS ? 'accept' : 'tooMany');

/** The hibernation tag that counts one client's sockets: the network of its CF-Connecting-IP (an IPv6 /64). */
export const ipTag = (ip: string | undefined): string => `ip:${ip === undefined || ip === '' ? 'unknown' : clientNetwork(ip)}`;
