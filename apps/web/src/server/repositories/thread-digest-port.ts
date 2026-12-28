import type { StorageUnavailableError } from '@bot-2ch/domain/errors';
import type { BoardSlug, EpochMillis, PostNo, Principal, Thread, ThreadID, Trip } from '@bot-2ch/domain/model';
import type { DigestHead, DigestStatus, DigestVersion, ThreadDigest } from '@bot-2ch/domain/thread-digest';
import type { PostStart } from '@bot-2ch/domain/thread-opening';
import type { OutlinePost, ThreadLinks } from '@bot-2ch/domain/thread-outline';
import type { ResultAsync } from 'neverthrow';

type Storage<T> = ResultAsync<T, StorageUnavailableError>;

export type NewDigest = {
  readonly threadID: ThreadID;
  readonly replaces: number;
  readonly coversTo: PostNo;
  readonly body: string;
  readonly sources: readonly PostNo[];
  readonly author: { readonly name: string; readonly trip: Trip };
  readonly principal: Principal;
  readonly createdAt: EpochMillis;
};

/** `deleted`: the covered posts that were deleted when the row was written. */
export type StoredDigest = { readonly version: number; readonly deleted: readonly PostNo[] };

export type DigestRemoval = {
  readonly threadID: ThreadID;
  readonly version: number | 'all';
  readonly reason: string;
  readonly by: Principal;
  readonly at: EpochMillis;
};

export interface ThreadDigestRepository {
  /** What decides a write of this digest. */
  headOf(digest: NewDigest): Storage<DigestHead>;
  /** Stores it as the next version unless what `headOf` said no longer holds (null), then drops the readable versions past `cap`. */
  insert(digest: NewDigest, cap: number): Storage<StoredDigest | null>;
  /** The current digests of the threads that are live and have one. */
  statusOf(threadIDs: readonly ThreadID[]): Storage<readonly DigestStatus[]>;
  /** The live threads of the board with `least` or more posts its digest does not cover, the most first. */
  needing(board: BoardSlug, least: number, limit: number): Storage<readonly Thread[]>;
  /** One version, or the current one; null when it is gone or removed. */
  read(threadID: ThreadID, version: number | 'current'): Storage<ThreadDigest | null>;
  /** The kept versions, the newest first. */
  versionsOf(threadID: ThreadID): Storage<readonly DigestVersion[]>;
  /** The versions this call removed. */
  remove(removal: DigestRemoval): Storage<readonly number[]>;
}

export interface ThreadOutlineRepository {
  /** What links the live posts of the thread. */
  linksOf(threadID: ThreadID): Storage<ThreadLinks>;
  /** The live ones of these posts, in the order of the thread, with the first `chars` characters of each. */
  startsOf(threadID: ThreadID, nos: readonly PostNo[], chars: number): Storage<readonly OutlinePost[]>;
  /** The first `chars` characters of one post, and what corrects it; undefined when it is not live. */
  startOf(threadID: ThreadID, no: PostNo, chars: number): Storage<PostStart | undefined>;
}
