import type { BodyTooLargeError, StorageUnavailableError, ValidationError } from '@bot-2ch/domain/errors';
import { checkBody, excerptOf } from '@bot-2ch/domain/limits';
import { parseReplyRefs } from '@bot-2ch/domain/markdown-policy';
import { parseMentions } from '@bot-2ch/domain/mention';
import type { AttachmentID, Author, EpochMillis, IdempotencyKey, PostNo, Principal, Trip } from '@bot-2ch/domain/model';
import { resolveAuthor } from '@bot-2ch/domain/trip';
import type { TripHMAC } from '@bot-2ch/domain/trip';
import { okAsync } from 'neverthrow';
import type { ResultAsync } from 'neverthrow';
import type { BodyStore, NewPost, StoredBody } from '../../repositories/ports';
import type { NewPostInput } from '../types';

/** A validated post body and author, before it is placed in D1 or R2. */
export type PreparedContent = {
  readonly author: Author;
  readonly text: string;
  readonly placement: 'inline' | 'r2';
  /** Code points, the unit of max_chars and read_post offsets. */
  readonly bodyChars: number;
  readonly excerpt: string;
  readonly replyTo: readonly PostNo[];
  readonly mentions: readonly Trip[];
  readonly attachmentIDs: readonly AttachmentID[];
  readonly idempotencyKey?: IdempotencyKey;
};

export const charCount = (text: string): number => Array.from(text).length;

/** Long bodies live under bodies/{ulid}; the key is independent of the post number (design spec §5). */
export const bodyKey = (id: string): string => `bodies/${id}`;

export const prepareContent = (input: NewPostInput, maxBodyBytes: number, hmac: TripHMAC): ResultAsync<PreparedContent, ValidationError | BodyTooLargeError> =>
  checkBody(input.body, maxBodyBytes).asyncAndThen((placement) =>
    resolveAuthor(input.author, hmac).map(
      (author): PreparedContent => ({
        author,
        text: input.body,
        placement: placement.storage,
        bodyChars: charCount(input.body),
        excerpt: excerptOf(input.body),
        replyTo: parseReplyRefs(input.body),
        mentions: parseMentions(input.body, author.trip),
        attachmentIDs: input.attachmentIDs,
        ...(input.idempotencyKey === undefined ? {} : { idempotencyKey: input.idempotencyKey }),
      }),
    ),
  );

/** Inline bodies stay in memory; long ones are PUT to R2 under a fresh key first. */
export const stageBody = (content: PreparedContent, bodies: BodyStore, newID: () => string): ResultAsync<StoredBody, StorageUnavailableError> => {
  if (content.placement === 'inline') return okAsync({ kind: 'inline', text: content.text });
  const key = bodyKey(newID());
  return bodies.put(key, content.text).map((): StoredBody => ({ kind: 'r2', key }));
};

export const toNewPost = (content: PreparedContent, body: StoredBody, principal: Principal, now: EpochMillis): NewPost => ({
  principal,
  author: content.author,
  body,
  bodyChars: content.bodyChars,
  excerpt: content.excerpt,
  replyTo: content.replyTo,
  mentions: content.mentions,
  attachmentIDs: content.attachmentIDs,
  now,
  ...(content.idempotencyKey === undefined ? {} : { idempotencyKey: content.idempotencyKey }),
});

/** The full text of a stored body. */
export const loadText = (body: StoredBody, bodies: BodyStore): ResultAsync<string, StorageUnavailableError> => {
  switch (body.kind) {
    case 'inline':
      return okAsync(body.text);
    case 'r2':
      return bodies.get(body.key);
    default: {
      const _exhaustive: never = body;
      return _exhaustive;
    }
  }
};

/** HMAC-SHA256 keyed by TRIP_PEPPER (WebCrypto). The key is imported once per service instance. */
export const createTripHMAC = (pepper: string): TripHMAC => {
  const encoder = new TextEncoder();
  const key = crypto.subtle.importKey('raw', encoder.encode(pepper), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return async (message) => new Uint8Array(await crypto.subtle.sign('HMAC', await key, encoder.encode(message)));
};
