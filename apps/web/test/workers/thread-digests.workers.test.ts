import { env } from 'cloudflare:workers';
import type { PostNo, Principal, Trip } from '@bot-2ch/domain/model';
import { MAX_DIGEST_VERSIONS } from '@bot-2ch/domain/thread-digest';
import { createExecutionContext, waitOnExecutionContext } from 'cloudflare:test';
import { ok, okAsync } from 'neverthrow';
import { beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../../src/server/app';
import type { NewDigest, ThreadDigestRepository } from '../../src/server/repositories/thread-digest-port';
import { createDB } from '../../src/server/repositories/d1';
import { createModerationRepository } from '../../src/server/repositories/moderation';
import { createThreadDigestRepository } from '../../src/server/repositories/thread-digests';
import { digestStatusSQL } from '../../src/server/repositories/thread-digests-sql';
import { makeWriteServices } from '../../src/server/write-services';
import { ALICE, BOB, NOW, OTHER_THREAD, resetDB, seedBoard, seedThread, THREAD } from './seed';

const AUTHOR = { name: 'bot', trip: 'AbCdEfGhIj' as Trip };
const digest = (fields: Partial<NewDigest> = {}): NewDigest => ({
  threadID: THREAD,
  replaces: 0,
  coversTo: 3 as PostNo,
  body: 'text >>1',
  sources: [1 as PostNo],
  author: AUTHOR,
  principal: ALICE,
  createdAt: NOW,
  ...fields,
});
const STATUS = { threadID: THREAD, version: 1, coversTo: 3, behind: 1, deletedNos: [], deletedOmitted: 0, author: AUTHOR, createdAt: NOW };

const seedPost = (no: number) =>
  env.DB.prepare("INSERT INTO posts (thread_id, no, seq, author_name, principal, body_inline, body_chars, text_chars, excerpt, created_at) VALUES (?1, ?2, ?2, 'a', 'alice', 'x', 1, 1, 'x', ?3)").bind(
    THREAD,
    no,
    NOW,
  );
const deletePost = async (no: number, at: number) => env.DB.prepare('UPDATE posts SET deleted_at = ?1 WHERE thread_id = ?2 AND no = ?3').bind(at, THREAD, no).run();

let digests: ThreadDigestRepository;

beforeEach(async () => {
  digests = createThreadDigestRepository(await resetDB());
  await seedBoard();
  await seedThread(THREAD, { postCount: 4 });
  await seedThread(OTHER_THREAD);
  await env.DB.batch([1, 2, 3, 4].map(seedPost));
});

describe('thread digest repository on D1', () => {
  it('reads back what it stored, and knows the request again', async () => {
    expect(await digests.headOf(digest())).toEqual(ok({ currentVersion: 0, known: null, missing: [], deleted: [] }));
    expect(await digests.insert(digest(), 20)).toEqual(ok({ version: 1, deleted: [] }));

    expect(await digests.statusOf([OTHER_THREAD, THREAD])).toEqual(ok([STATUS]));
    expect(await digests.read(THREAD, 'current')).toEqual(ok({ ...STATUS, body: 'text >>1' }));
    expect(await digests.read(THREAD, 2)).toEqual(ok(null));
    expect(await digests.headOf(digest())).toEqual(ok({ currentVersion: 1, known: { version: 1, removed: false }, missing: [], deleted: [] }));
  });

  it('lets one of the writes that arrive together win', async () => {
    const outcomes = await Promise.all(['a', 'b', 'c', 'd'].map((text) => digests.insert(digest({ body: `${text} >>1` }), 20)));

    expect(outcomes.map((outcome) => outcome._unsafeUnwrap()).filter((stored) => stored !== null)).toEqual([{ version: 1, deleted: [] }]);
    expect((await digests.versionsOf(THREAD))._unsafeUnwrap()).toHaveLength(1);
  });

  it('stores a request sent twice at once a single time', async () => {
    const outcomes = await Promise.all([digests.insert(digest(), 20), digests.insert(digest(), 20)]);

    expect(outcomes.map((outcome) => outcome._unsafeUnwrap()).filter((stored) => stored !== null)).toEqual([{ version: 1, deleted: [] }]);
  });

  it('keeps at most the cap, the newest first', async () => {
    for (const replaces of [0, 1, 2, 3]) await digests.insert(digest({ replaces, principal: BOB }), 3);

    expect((await digests.versionsOf(THREAD)).map((rows) => rows.map((row) => row.version))).toEqual(ok([4, 3, 2]));
  });

  it('flags what was deleted, in order, and refuses it as a source', async () => {
    await digests.insert(digest({ sources: [1, 2] as PostNo[] }), 20);
    await deletePost(3, NOW + 1);
    await deletePost(2, NOW - 1);

    expect((await digests.statusOf([THREAD])).map(([row]) => row?.deletedNos)).toEqual(ok([2, 3]));
    expect((await digests.headOf(digest({ sources: [3, 2] as PostNo[] }))).map((head) => head.missing)).toEqual(ok([2, 3]));
    expect(await digests.insert(digest({ replaces: 1, sources: [2 as PostNo] }), 20)).toEqual(ok(null));
  });

  it('goes back to the version before a removed one', async () => {
    await digests.insert(digest(), 20);
    await digests.insert(digest({ replaces: 1, body: 'spam >>1' }), 20);
    const removal = { threadID: THREAD, version: 2, reason: 'spam', by: BOB, at: NOW } as const;

    expect(await digests.remove(removal)).toEqual(ok([2]));
    expect(await digests.remove(removal)).toEqual(ok([]));
    expect(await digests.statusOf([THREAD])).toEqual(ok([STATUS]));
    expect(await digests.headOf(digest({ replaces: 1, body: 'spam >>1' }))).toEqual(ok({ currentVersion: 1, known: { version: 2, removed: true }, missing: [], deleted: [] }));
  });

  it('finds the deleted posts through the index of deleted posts, not through every post', async () => {
    const { sql, binds } = digestStatusSQL([THREAD]);
    const plan = await env.DB.prepare(`EXPLAIN QUERY PLAN ${sql}`)
      .bind(...binds)
      .all<{ readonly detail: string }>();

    const details = plan.results.map((row) => row.detail).join('\n');
    expect(details).toContain('posts_deleted_idx');
    expect(details).not.toMatch(/SCAN (p|d|t|b)\b/);
  });
});

describe('a deletion that took its time before the digest did', () => {
  const deletion = async (no: number) => createModerationRepository(createDB(env.DB)).deletePost(THREAD, no as PostNo, 'spam', BOB, NOW - 5);

  it('is named by the write when it committed before the digest, even after the service read the thread', async () => {
    await digests.headOf(digest());
    await deletion(2);

    expect(await digests.insert(digest(), 20)).toEqual(ok({ version: 1, deleted: [2] }));
  });

  it('is named by every read when it committed after the digest', async () => {
    await digests.insert(digest(), 20);
    await deletion(2);

    expect((await digests.statusOf([THREAD])).map(([row]) => row?.deletedNos)).toEqual(ok([2]));
  });

  it('keeps its own time in a thread without a digest', async () => {
    await deletion(2);

    expect(await env.DB.prepare('SELECT deleted_at FROM posts WHERE thread_id = ? AND no = 2').bind(THREAD).first('deleted_at')).toBe(NOW - 5);
  });
});

describe('the digest tools through /mcp on local D1', () => {
  const lines: string[] = [];
  const ADMIN = 'admin@example.com';
  const realtime = { notify: () => okAsync(undefined), connect: () => okAsync(new Response(null)) };
  const bindings = {
    ...env,
    ENVIRONMENT: 'production',
    ACCESS_TEAM_DOMAIN: 'team',
    ACCESS_AUD: 'aud',
    ADMIN_PRINCIPALS: ADMIN,
    TRIP_PEPPER: 'test-pepper',
    RATE_LIMITER: { limit: async () => ({ success: true }) },
  } as unknown as Env;
  const appFor = (email: string) =>
    createApp((b, ctx) => ({ ...makeWriteServices(b, ctx, realtime), realtime }), {
      verifyAccessToken: () => okAsync({ email }),
      print: (line) => {
        lines.splice(lines.length, 0, line);
      },
      renderPage: () => new Response('page'),
    });
  const call = async (email: string, name: string, args: object) => {
    const ctx = createExecutionContext();
    const headers = { 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'cf-access-jwt-assertion': 'token' };
    const body = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: { thread_id: THREAD, ...args } } });
    const res = await appFor(email).request('/mcp', { method: 'POST', headers: { ...headers, 'content-length': String(body.length) }, body }, bindings, ctx);
    const text = await res.text();
    await waitOnExecutionContext(ctx);
    const message = JSON.parse(text.startsWith('{') ? text : (text.split('\n').find((line) => line.startsWith('data: ')) ?? '').slice('data: '.length));
    return JSON.parse(message.result.content[0].text) as Record<string, unknown>;
  };
  const write = (email: string, fields: object = {}) => call(email, 'write_thread_digest', { author: 'bot#sentinel-secret', body: 'v1 >>1', covers_to_no: 4, replaces_version: 0, ...fields });

  it('writes, resends, refuses a stale rewrite, shows it in read_thread, and lets only an administrator remove it', async () => {
    expect(await write('a@example.com')).toMatchObject({ version: 1, duplicate: false });
    expect(await write('a@example.com')).toMatchObject({ version: 1, duplicate: true });
    expect(await write('b@example.com', { body: 'other >>1' })).toMatchObject({ code: 'THREAD_DIGEST_CONFLICT', current_version: 1 });
    expect(await write('b@example.com', { body: 'v2 >>2', replaces_version: 1 })).toMatchObject({ version: 2 });
    await seedPost(5).run();
    await env.DB.prepare('UPDATE threads SET post_count = 5 WHERE id = ?1').bind(THREAD).run();

    expect(await call('a@example.com', 'read_thread', {})).toMatchObject({ thread: { digest: { version: 2, covers_to_no: 4, behind: 1, deleted_nos: [] } } });
    expect(await call('a@example.com', 'read_thread_digest', { version: 1 })).toMatchObject({ body: 'v1 >>1', versions: [{ version: 2 }, { version: 1 }] });
    expect(await call('a@example.com', 'delete_thread_digest', { version: 2, reason: 'x' })).toMatchObject({ code: 'FORBIDDEN' });
    expect(await call(ADMIN, 'delete_thread_digest', { version: 2, reason: 'x' })).toMatchObject({ deleted_versions: [2], current: { version: 1 } });
    expect(await write('b@example.com', { body: 'v2 >>2', replaces_version: 1 })).toMatchObject({ code: 'VALIDATION_FAILED' });
  });

  it('lists the thread until a digest covers it, and answers an outline until then', async () => {
    const debt = () => call('a@example.com', 'list_threads', { board: 'news', needs_digest: true });
    await env.DB.prepare('UPDATE threads SET post_count = 34 WHERE id = ?1').bind(THREAD).run();
    await env.DB.batch(
      [
        `INSERT INTO post_replies (thread_id, from_no, to_no) VALUES ('${THREAD}', 3, 2), ('${THREAD}', 4, 2)`,
        `INSERT INTO post_corrections (thread_id, to_no, from_no) VALUES ('${THREAD}', 1, 3)`,
        `INSERT INTO post_questions (thread_id, no, seq) VALUES ('${THREAD}', 2, 2)`,
        `INSERT INTO post_answers (question_thread_id, question_no, answer_thread_id, answer_no, linked_by_trip, linked_by_principal, linked_at) VALUES ('${THREAD}', 2, '${THREAD}', 4, 't', 'p', 1)`,
      ].map((sql) => env.DB.prepare(sql)),
    );

    expect(await debt()).toMatchObject({ threads: [{ id: THREAD, digest: null }], next_cursor: null });
    expect(await call('a@example.com', 'read_thread_digest', {})).toMatchObject({
      digest: null,
      outline: {
        questions: [{ no: 2, answered_by: [{ thread_id: THREAD, no: 4 }] }],
        corrections: [{ no: 1, valid_now: [3] }],
        most_replied: [{ no: 2, replies: 2 }],
        posts: [{ no: 1, excerpt: 'x', valid_now: [3] }, { no: 2 }, { no: 3 }, { no: 4 }],
      },
    });

    expect(await write('a@example.com')).toMatchObject({ version: 1 });
    expect(await debt()).toMatchObject({ threads: [{ id: THREAD, digest: { covers_to_no: 4, behind: 30 } }] });
    expect(await write('a@example.com', { covers_to_no: 5, replaces_version: 1 })).toMatchObject({ version: 2 });
    expect(await debt()).toEqual({ threads: [], next_cursor: null });
    expect(await call('a@example.com', 'read_thread_digest', {})).toMatchObject({ version: 2, body: 'v1 >>1' });
  });

  it('refuses a banned principal', async () => {
    await env.DB.prepare("INSERT INTO banned_principals (principal, reason, banned_by, created_at) VALUES ('a@example.com', 'x', 'admin', 1)").run();

    expect(await write('a@example.com')).toMatchObject({ code: 'PRINCIPAL_BANNED' });
  });

  it('keeps the secret out of the log and out of every column', async () => {
    await write('a@example.com');

    const stored = await env.DB.prepare('SELECT * FROM thread_digests').all();
    expect(stored.results).toHaveLength(1);
    expect(lines.join('\n')).toContain('write_thread_digest author=bot#***');
    expect(JSON.stringify([lines, stored.results])).not.toContain('sentinel-secret');
  });
});

it('keeps no more versions than the tools promise', async () => {
  const ctx = createExecutionContext();
  const realtime = { notify: () => okAsync(undefined), connect: () => okAsync(new Response(null)) };
  const services = makeWriteServices({ ...env, TRIP_PEPPER: 'p', RATE_LIMITER: { limit: async () => ({ success: true }) } } as unknown as Env, ctx, realtime);
  for (const replaces of Array.from({ length: MAX_DIGEST_VERSIONS + 2 }, (_, i) => i))
    await services.threadDigest.write('a@example.com' as Principal, { threadID: THREAD, author: 'bot#sentinel-secret', body: `v${replaces} >>1`, coversTo: 4 as PostNo, replaces });

  const versions = (await digests.versionsOf(THREAD))._unsafeUnwrap().map((row) => row.version);
  expect([versions.length, versions[0], versions.at(-1)]).toEqual([MAX_DIGEST_VERSIONS, MAX_DIGEST_VERSIONS + 2, 3]);
});
