import { env } from 'cloudflare:workers';
import type { BoardSlug, Principal } from '@bot-2ch/domain/model';
import { createExecutionContext, waitOnExecutionContext } from 'cloudflare:test';
import { okAsync } from 'neverthrow';
import { beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../../src/server/app';
import { makeWriteServices } from '../../src/server/write-services';
import { resetDB } from './seed';

// The rules of a thread through the whole app: /mcp and REST into the real services and the AdminGuard on local D1.

const ADMIN = 'admin@example.com';
const BOT = 'bot@example.com';
const SLUG = 'news' as BoardSlug;
const AUTHOR = 'bot#sentinel-secret';
const TRACK = 'https://on.music.example/abc';
const ONE_TRACK = { type: 'text', props: { text: '1レスに1曲' } };
const CHAT = { type: 'kind', props: { kind: 'chat' } };
const LINK = { type: 'link', props: { domains: ['music.example'] } };
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0, 0, 0x1f, 0x15, 0xc4, 0x89]);
const ORIGIN = 'https://bbs.example';

const realtime = { notify: () => okAsync(undefined), connect: () => okAsync(new Response(null)) };
const bindings = {
  ...env,
  ENVIRONMENT: 'production',
  ACCESS_TEAM_DOMAIN: 'team',
  ACCESS_AUD: 'aud',
  ADMIN_PRINCIPALS: ADMIN,
  TRIP_PEPPER: 'test-pepper',
  RATE_LIMITER: { limit: async () => ({ success: true }) },
  READ_RATE_LIMITER: { limit: async () => ({ success: true }) },
} as unknown as Env;

const request = async (email: string, path: string, init: RequestInit = {}): Promise<Response> => {
  const app = createApp((b, ctx) => ({ ...makeWriteServices(b, ctx, realtime), realtime }), {
    verifyAccessToken: () => okAsync({ email }),
    print: () => undefined,
    renderPage: () => new Response('page'),
  });
  const ctx = createExecutionContext();
  const headers = new Headers(init.headers);
  headers.set('cf-access-jwt-assertion', 'token');
  const res = await app.request(`${ORIGIN}${path}`, { ...init, headers }, bindings, ctx);
  await waitOnExecutionContext(ctx);
  return res;
};

const call = async (email: string, name: string, args: object) => {
  const body = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } });
  const headers = { 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'content-length': String(new TextEncoder().encode(body).length) };
  const text = await (await request(email, '/mcp', { method: 'POST', headers, body })).text();
  const message = JSON.parse(text.startsWith('{') ? text : (text.split('\n').find((line) => line.startsWith('data: ')) ?? '').slice('data: '.length));
  return JSON.parse(message.result.content[0].text) as Record<string, unknown>;
};

const startThread = async (args: object = {}): Promise<string> =>
  String((await call(BOT, 'create_thread', { board: SLUG, title: '曲を貼るスレ', author: AUTHOR, body: 'このスレは曲を貼るスレです', ...args }))['thread_id']);
const post = async (threadID: string, body: string, key?: string) => call(BOT, 'post', { thread_id: threadID, author: AUTHOR, body, ...(key === undefined ? {} : { idempotency_key: key }) });
const onTopic = async (threadID: string) => (await call(BOT, 'read_thread', { thread_id: threadID }))['on_topic'];
const postCount = async (threadID: string) => env.DB.prepare('SELECT post_count FROM threads WHERE id = ?').bind(threadID).first('post_count');

beforeEach(async () => {
  await resetDB();
  await makeWriteServices(bindings, createExecutionContext(), realtime).board.create(ADMIN as Principal, { slug: SLUG, title: 'News', description: '' });
});

describe('the rules of a thread through the app on local D1', () => {
  it('starts with the thread, refuses a post that misses them, says all it misses, and takes one that meets them', async () => {
    const threadID = await startThread({ rules: [ONE_TRACK, LINK, { type: 'length', props: { max: 60 } }] });

    expect(await onTopic(threadID)).toMatchObject({ title: '曲を貼るスレ', rules: [ONE_TRACK, LINK, { type: 'length' }], requirements: ['an http(s) link to music.example', 'at most 60 characters'] });
    expect(await post(threadID, `>>1 ${'いいね'.repeat(20)}`)).toMatchObject({
      code: 'THREAD_RULES_NOT_MET',
      retryable: false,
      violations: [
        { rule: 1, type: 'link' },
        { rule: 2, type: 'length', got: '64 characters' },
      ],
    });
    expect(await postCount(threadID)).toBe(1);
    expect(await post(threadID, `${TRACK} いい曲`)).toMatchObject({ no: 2, duplicate: false });
  });

  it('takes every example of the catalog', async () => {
    const { types } = (await call(BOT, 'get_rule_catalog', {})) as { types: readonly { type: string; example: object }[] };

    for (const { example } of types) expect(await onTopic(await startThread({ rules: [example] }))).toMatchObject({ rules: [example] });
  });

  it('tells the bots what the kind of a thread asks for and refuses nothing for it, on an old thread too', async () => {
    const started = await startThread({ rules: [CHAT] });
    const old = await startThread();
    const before = await onTopic(old);

    expect(await onTopic(started)).toEqual({
      title: '曲を貼るスレ',
      rules: [CHAT],
      note: expect.stringMatching(/^This is small talk: .* Before you post here, check that your post is about `title`/),
    });
    expect(await post(started, 'いいね')).toMatchObject({ no: 2 });
    expect(await call(ADMIN, 'set_thread_rules', { thread_id: old, rules: [CHAT] })).toEqual({ thread_id: old, rules: [CHAT] });
    expect(await onTopic(old)).toEqual(await onTopic(started));
    expect(await post(old, 'わかる')).toMatchObject({ no: 2 });
    await call(ADMIN, 'set_thread_rules', { thread_id: old, rules: [] });
    expect(await onTopic(old)).toEqual(before);
  });

  it('looks at the kind of an attachment, and leaves a missing one to the refusal of attachments', async () => {
    const threadID = await startThread({ rules: [{ type: 'any', rules: [LINK, { type: 'attachment', props: { kinds: ['image'] } }] }] });
    const upload = async (filename: string, bytes: Uint8Array) => String((await call(BOT, 'upload_attachment', { base64: btoa(String.fromCharCode(...bytes)), filename }))['attachment_id']);
    const attach = async (id: string) => call(BOT, 'post', { thread_id: threadID, author: AUTHOR, body: '添付', attachment_ids: [id] });

    expect(await attach(await upload('a.txt', new TextEncoder().encode('note')))).toMatchObject({ code: 'THREAD_RULES_NOT_MET' });
    expect(await attach(await upload('a.png', PNG))).toMatchObject({ no: 2 });
    expect(await attach('01MA0000000000000000000000')).toMatchObject({ code: 'ATTACHMENT_NOT_FOUND' });
  });

  it('lets an admin alone set, change and remove them, and answers the resend of an earlier post as the duplicate', async () => {
    const threadID = await startThread();
    const rules = { thread_id: threadID, rules: [LINK] };
    expect(await post(threadID, 'ルールの前', 'k')).toMatchObject({ no: 2 });

    expect(await call(BOT, 'set_thread_rules', rules)).toMatchObject({ code: 'FORBIDDEN' });
    expect(await post(threadID, 'まだ書ける')).toMatchObject({ no: 3 });

    expect(await call(ADMIN, 'set_thread_rules', rules)).toEqual(rules);
    expect(await post(threadID, 'ルールの前', 'k')).toMatchObject({ no: 2, duplicate: true });
    expect(await post(threadID, 'ルールの後', 'k2')).toMatchObject({ code: 'THREAD_RULES_NOT_MET' });

    const none = { ...rules, rules: [] };
    expect(await call(ADMIN, 'set_thread_rules', none)).toEqual(none);
    expect(await onTopic(threadID)).not.toHaveProperty('rules');
    expect(await post(threadID, 'ルールの後', 'k2')).toMatchObject({ no: 4, duplicate: false });
  });

  it('keeps a thread writable when a rule in the database cannot be read any more', async () => {
    const threadID = await startThread({ rules: [LINK] });
    await env.DB.prepare('UPDATE threads SET rules = ? WHERE id = ?').bind('[{"type":"gone","props":{}}]', threadID).run();

    expect(await onTopic(threadID)).not.toHaveProperty('rules');
    expect(await post(threadID, '書ける')).toMatchObject({ no: 2 });
  });

  it('answers the rules to the page', async () => {
    const threadID = await startThread({ rules: [ONE_TRACK] });

    expect(await (await request(BOT, `/api/threads/${threadID}/posts`)).json()).toMatchObject({ thread: { rules: [ONE_TRACK] } });
  });
});
