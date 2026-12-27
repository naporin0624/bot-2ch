import { StorageUnavailableError } from '@bot-2ch/domain/errors';
import { drizzle } from 'drizzle-orm/d1';
import { ResultAsync } from 'neverthrow';
import * as schema from '../../db/schema';
import type { Bindable } from './sql';

export const createDB = (d1: D1Database) => drizzle(d1, { schema });

export type DB = ReturnType<typeof createDB>;

export const prepare = (d1: D1Database, sql: string, binds: readonly Bindable[]): D1PreparedStatement => d1.prepare(sql).bind(...binds);

/** Any D1 / R2 failure the caller cannot act on: retryable 503. */
export const fromStorage = <T>(promise: Promise<T>): ResultAsync<T, StorageUnavailableError> => ResultAsync.fromPromise(promise, (cause) => new StorageUnavailableError({ cause }));

/** Which constraint a failed D1 statement hit (D1 reports SQLite's message text). */
export type ConstraintHit = 'idempotency-key' | 'attachment' | 'correction' | 'answer' | 'branch' | 'other';

const messageOf = (error: unknown): string => {
  if (!(error instanceof Error)) return String(error);
  return error.cause instanceof Error ? `${error.message} ${error.cause.message}` : error.message;
};

/**
 * Only UNIQUE(principal, idempotency_key) is a resend. An attachment row that failed the attach conditions
 * (NOT NULL) or is already in another post (UNIQUE attachment_id) is a stale attachment;
 * a corrected or answered post, or the source of a branch, that failed its conditions (NOT NULL) is stale. Anything else — a
 * PK(thread_id, no) or seq collision — is a numbering bug and stays a storage error.
 */
export const constraintHit = (error: unknown): ConstraintHit => {
  const message = messageOf(error);
  if (message.includes('UNIQUE constraint failed: posts.principal, posts.idempotency_key')) return 'idempotency-key';
  if (message.includes('constraint failed: post_attachments.attachment_id')) return 'attachment';
  if (message.includes('constraint failed: post_corrections.to_no')) return 'correction';
  if (message.includes('constraint failed: post_answers.question_no')) return 'answer';
  if (message.includes('constraint failed: thread_branches.source_no')) return 'branch';
  return 'other';
};
