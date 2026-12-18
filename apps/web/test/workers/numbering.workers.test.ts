import { applyD1Migrations } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { beforeEach, describe, expect, it } from 'vitest';

// Spike (design spec §4, §10): the numbering batch is atomic in D1, honours the 1000 cap,
// and `changes()` in statement 2 sees statement 1 of the same batch.

const THREAD = '01JFZ8Y3X5K7M9N0P1Q2R3S4TA';

type Write = { readonly principal: string; readonly key?: string; readonly body?: string; readonly now?: number };

const numberingBatch = (db: D1Database, threadID: string, write: Write) => {
  const now = write.now ?? 1_700_000_000_000;
  const body = write.body ?? 'hello';
  return db.batch([
    db
      .prepare('UPDATE threads SET post_count = post_count + 1, last_posted_at = ?1 WHERE id = ?2 AND post_count < 1000 AND is_archived = 0 AND deleted_at IS NULL RETURNING post_count')
      .bind(now, threadID),
    db
      .prepare(
        `INSERT INTO posts (thread_id, no, seq, author_name, principal, idempotency_key, body_inline, body_chars, excerpt, created_at)
         SELECT id, post_count, (SELECT COALESCE(MAX(seq), 0) + 1 FROM posts), '名無し', ?2, ?3, ?4, length(?4), substr(?4, 1, 280), ?5
         FROM threads WHERE id = ?1 AND changes() = 1
         RETURNING no`,
      )
      .bind(threadID, write.principal, write.key ?? null, body, now),
  ]);
};

const postCount = async (threadID = THREAD) => (await env.DB.prepare('SELECT post_count FROM threads WHERE id = ?').bind(threadID).first<{ post_count: number }>())?.post_count;
const postNos = async (threadID = THREAD) => (await env.DB.prepare('SELECT no FROM posts WHERE thread_id = ? ORDER BY no').bind(threadID).all<{ no: number }>()).results.map((row) => row.no);

const seedThread = async (threadID: string, fields: { readonly postCount?: number; readonly archived?: boolean; readonly deleted?: boolean } = {}) => {
  await env.DB.prepare('INSERT OR IGNORE INTO boards (slug, title, description, created_by_principal, created_at) VALUES (?, ?, ?, ?, ?)').bind('news', 'News', '', 'admin', 1).run();
  await env.DB.prepare('INSERT INTO threads (id, board_slug, title, created_by_principal, created_at, last_posted_at, post_count, is_archived, deleted_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .bind(threadID, 'news', 't', 'admin', 1, 1, fields.postCount ?? 0, fields.archived === true ? 1 : 0, fields.deleted === true ? 5 : null)
    .run();
};

beforeEach(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
  await env.DB.batch([env.DB.prepare('DELETE FROM posts'), env.DB.prepare('DELETE FROM threads'), env.DB.prepare('DELETE FROM boards')]);
});

describe('numbering batch', () => {
  it('numbers the first post 1 and returns it from RETURNING', async () => {
    await seedThread(THREAD);

    const [bumped, inserted] = await numberingBatch(env.DB, THREAD, { principal: 'p' });

    expect(bumped?.results).toEqual([{ post_count: 1 }]);
    expect(inserted?.results).toEqual([{ no: 1 }]);
    expect(await postNos()).toEqual([1]);
  });

  it('numbers sequential posts without gaps', async () => {
    await seedThread(THREAD);

    for (const _ of [1, 2, 3]) await numberingBatch(env.DB, THREAD, { principal: 'p' });

    expect(await postNos()).toEqual([1, 2, 3]);
    expect(await postCount()).toBe(3);
  });

  it.each([
    ['full (1000 posts)', { postCount: 1000 }, 1000],
    ['archived', { archived: true }, 0],
    ['deleted', { deleted: true }, 0],
  ] as const)('inserts nothing into a %s thread, even right after a successful batch', async (_name, fields, count) => {
    const open = '01JFZ8Y3X5K7M9N0P1Q2R3S4TB';
    await seedThread(open);
    await seedThread(THREAD, fields);
    await numberingBatch(env.DB, open, { principal: 'p' });

    const [bumped, inserted] = await numberingBatch(env.DB, THREAD, { principal: 'p' });

    expect(bumped?.results).toEqual([]);
    expect(inserted?.results).toEqual([]);
    expect(await postNos()).toEqual([]);
    expect(await postCount()).toBe(count);
  });

  it('inserts nothing into a missing thread', async () => {
    const [bumped, inserted] = await numberingBatch(env.DB, THREAD, { principal: 'p' });

    expect(bumped?.results).toEqual([]);
    expect(inserted?.results).toEqual([]);
  });

  it('stops at exactly 1000', async () => {
    await seedThread(THREAD, { postCount: 999 });

    await numberingBatch(env.DB, THREAD, { principal: 'p' });
    const [bumped] = await numberingBatch(env.DB, THREAD, { principal: 'p' });

    expect(await postNos()).toEqual([1000]);
    expect(bumped?.results).toEqual([]);
    expect(await postCount()).toBe(1000);
  });

  it('rolls the post_count bump back when the idempotency key collides, and names the index', async () => {
    await seedThread(THREAD);
    await numberingBatch(env.DB, THREAD, { principal: 'p', key: 'k1' });

    const error = await numberingBatch(env.DB, THREAD, { principal: 'p', key: 'k1' }).then(
      () => undefined,
      (caught: unknown) => caught,
    );

    expect(String(error)).toMatch(/UNIQUE constraint failed: posts\.principal, posts\.idempotency_key/);
    expect(await postCount()).toBe(1);
    expect(await postNos()).toEqual([1]);
  });

  it('answers a retry of the post that filled the thread with an empty bump, not a key collision', async () => {
    await seedThread(THREAD, { postCount: 999 });
    await numberingBatch(env.DB, THREAD, { principal: 'p', key: 'k1' });

    const [bumped, inserted] = await numberingBatch(env.DB, THREAD, { principal: 'p', key: 'k1' });

    // The write path must look the key up before reporting THREAD_FULL, or the retry loses its `duplicate`.
    expect(bumped?.results).toEqual([]);
    expect(inserted?.results).toEqual([]);
    expect(await postNos()).toEqual([1000]);
  });

  it('lets another principal reuse the same key', async () => {
    await seedThread(THREAD);

    await numberingBatch(env.DB, THREAD, { principal: 'p', key: 'k1' });
    await numberingBatch(env.DB, THREAD, { principal: 'q', key: 'k1' });

    expect(await postNos()).toEqual([1, 2]);
  });

  it('allows any number of posts without a key (NULLs are distinct)', async () => {
    await seedThread(THREAD);

    await numberingBatch(env.DB, THREAD, { principal: 'p' });
    await numberingBatch(env.DB, THREAD, { principal: 'p' });

    expect(await postNos()).toEqual([1, 2]);
  });

  it('gives 10 concurrent writes from 995 exactly 5 contiguous numbers', async () => {
    await seedThread(THREAD, { postCount: 995 });

    const results = await Promise.all(Array.from({ length: 10 }, (_, index) => numberingBatch(env.DB, THREAD, { principal: `p${index}` })));

    expect(results.filter(([bumped]) => (bumped?.results.length ?? 0) === 1)).toHaveLength(5);
    expect(await postNos()).toEqual([996, 997, 998, 999, 1000]);
    expect(await postCount()).toBe(1000);
  });

  it('assigns a strictly increasing global seq across threads', async () => {
    const other = '01JFZ8Y3X5K7M9N0P1Q2R3S4TB';
    await seedThread(THREAD);
    await seedThread(other);

    await numberingBatch(env.DB, THREAD, { principal: 'p' });
    await numberingBatch(env.DB, other, { principal: 'p' });
    await numberingBatch(env.DB, THREAD, { principal: 'p' });

    const seqs = (await env.DB.prepare('SELECT thread_id, no, seq FROM posts ORDER BY seq').all<{ thread_id: string; no: number; seq: number }>()).results;
    expect(seqs).toEqual([
      { thread_id: THREAD, no: 1, seq: 1 },
      { thread_id: other, no: 1, seq: 2 },
      { thread_id: THREAD, no: 2, seq: 3 },
    ]);
  });
});

describe('posts_fts (trigram)', () => {
  const search = async (query: string) =>
    (await env.DB.prepare('SELECT thread_id, no, board_slug FROM posts_fts WHERE posts_fts MATCH ?').bind(query).all<{ thread_id: string; no: number; board_slug: string }>()).results;

  it('finds a post by a 3-character query, tagged with its board', async () => {
    await seedThread(THREAD);
    await numberingBatch(env.DB, THREAD, { principal: 'p', body: '今日の雑談スレです' });

    expect(await search('雑談ス')).toEqual([{ thread_id: THREAD, no: 1, board_slug: 'news' }]);
  });

  it('does not match a 2-character query (callers fall back to LIKE)', async () => {
    await seedThread(THREAD);
    await numberingBatch(env.DB, THREAD, { principal: 'p', body: '今日の雑談スレです' });

    expect(await search('雑談')).toEqual([]);
  });

  it('drops a post from the index when it is soft-deleted', async () => {
    await seedThread(THREAD);
    await numberingBatch(env.DB, THREAD, { principal: 'p', body: '今日の雑談スレです' });

    await env.DB.prepare('UPDATE posts SET deleted_at = 9, deleted_reason = ? WHERE thread_id = ? AND no = 1').bind('spam', THREAD).run();

    expect(await search('雑談ス')).toEqual([]);
  });

  it('keys the index by posts.seq, not the implicit rowid that VACUUM may renumber', async () => {
    await seedThread(THREAD);
    await env.DB.prepare(
      `INSERT INTO posts (thread_id, no, seq, author_name, principal, body_inline, body_chars, excerpt, created_at) VALUES (?1, 1, 42, '名無し', 'p', '今日の雑談スレです', 9, '今日の雑談スレです', 1)`,
    )
      .bind(THREAD)
      .run();

    const rows = (await env.DB.prepare('SELECT rowid AS id FROM posts_fts').all<{ id: number }>()).results;
    expect(rows).toEqual([{ id: 42 }]);

    await env.DB.prepare('UPDATE posts SET deleted_at = 9 WHERE seq = 42').run();
    expect(await search('雑談ス')).toEqual([]);
  });

  it('keeps the other posts when one is soft-deleted', async () => {
    await seedThread(THREAD);
    await numberingBatch(env.DB, THREAD, { principal: 'p', body: '今日の雑談スレです' });
    await numberingBatch(env.DB, THREAD, { principal: 'p', body: '明日の雑談スレです' });

    await env.DB.prepare('UPDATE posts SET deleted_at = 9 WHERE thread_id = ? AND no = 1').bind(THREAD).run();

    expect(await search('雑談ス')).toEqual([{ thread_id: THREAD, no: 2, board_slug: 'news' }]);
  });

  it('drops every post of a soft-deleted thread and keeps the other threads', async () => {
    const other = '01JFZ8Y3X5K7M9N0P1Q2R3S4TB';
    await seedThread(THREAD);
    await seedThread(other);
    await numberingBatch(env.DB, THREAD, { principal: 'p', body: '今日の雑談スレです' });
    await numberingBatch(env.DB, THREAD, { principal: 'p', body: '明日の雑談スレです' });
    await numberingBatch(env.DB, other, { principal: 'p', body: '別の雑談スレです' });

    await env.DB.prepare('UPDATE threads SET deleted_at = 9 WHERE id = ?').bind(THREAD).run();

    expect(await search('雑談ス')).toEqual([{ thread_id: other, no: 1, board_slug: 'news' }]);
  });

  it('drops every post of a soft-deleted board and keeps the other boards', async () => {
    const other = '01JFZ8Y3X5K7M9N0P1Q2R3S4TB';
    await seedThread(THREAD);
    await env.DB.prepare('INSERT INTO boards (slug, title, description, created_by_principal, created_at) VALUES (?, ?, ?, ?, ?)').bind('misc', 'Misc', '', 'admin', 1).run();
    await env.DB.prepare('INSERT INTO threads (id, board_slug, title, created_by_principal, created_at, last_posted_at, post_count, is_archived) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .bind(other, 'misc', 't', 'admin', 1, 1, 0, 0)
      .run();
    await numberingBatch(env.DB, THREAD, { principal: 'p', body: '今日の雑談スレです' });
    await numberingBatch(env.DB, other, { principal: 'p', body: '別の雑談スレです' });

    await env.DB.prepare('UPDATE boards SET deleted_at = 9 WHERE slug = ?').bind('news').run();

    expect(await search('雑談ス')).toEqual([{ thread_id: other, no: 1, board_slug: 'misc' }]);
  });
});
