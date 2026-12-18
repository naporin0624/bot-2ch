import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { Fragment } from './sql';

// An in-memory SQLite (Node's, with FTS5) holding every D1 migration, for the pure SQL builders' tests. The workers
// tests check the same SQL on D1; these run where mutation testing reaches.

const MIGRATIONS = join(import.meta.dirname, '../../db/migrations');

export const migratedSQLite = (): DatabaseSync => {
  const db = new DatabaseSync(':memory:');
  for (const name of readdirSync(MIGRATIONS)
    .filter((file) => file.endsWith('.sql'))
    .toSorted())
    db.exec(readFileSync(join(MIGRATIONS, name), 'utf8'));
  return db;
};

export const rowsOf = <Row>(db: DatabaseSync, { sql, binds }: Fragment): readonly Row[] => db.prepare(sql).all(...binds) as Row[];

export type BoardSeed = { readonly slug: string; readonly createdAt: number; readonly deletedAt?: number };
export type ThreadSeed = { readonly id: string; readonly board: string; readonly title?: string; readonly createdAt: number; readonly lastPostedAt: number; readonly deletedAt?: number };
export type PostSeed = { readonly thread: string; readonly no: number; readonly seq: number; readonly text: string; readonly trip?: string; readonly createdAt?: number; readonly deletedAt?: number };

export const seedBoard = (db: DatabaseSync, board: BoardSeed): void => {
  db.prepare("INSERT INTO boards (slug, title, description, created_by_principal, created_at, deleted_at) VALUES (?, ?, '', 'a', ?, ?)").run(
    board.slug,
    board.slug,
    board.createdAt,
    board.deletedAt ?? null,
  );
};

export const seedThread = (db: DatabaseSync, thread: ThreadSeed): void => {
  db.prepare("INSERT INTO threads (id, board_slug, title, created_by_principal, created_at, last_posted_at, post_count, deleted_at) VALUES (?, ?, ?, 'a', ?, ?, 0, ?)").run(
    thread.id,
    thread.board,
    thread.title ?? thread.id,
    thread.createdAt,
    thread.lastPostedAt,
    thread.deletedAt ?? null,
  );
};

export const seedPost = (db: DatabaseSync, post: PostSeed): void => {
  db.prepare("INSERT INTO posts (thread_id, no, seq, author_name, author_trip, principal, body_inline, body_chars, excerpt, created_at, deleted_at) VALUES (?, ?, ?, 'a', ?, 'a', ?, ?, ?, ?, ?)").run(
    post.thread,
    post.no,
    post.seq,
    post.trip ?? null,
    post.text,
    post.text.length,
    post.text,
    post.createdAt ?? 100,
    post.deletedAt ?? null,
  );
};
