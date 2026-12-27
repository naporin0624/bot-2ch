import { env } from 'cloudflare:workers';
import type { BoardSlug, Principal } from '@bot-2ch/domain/model';
import { createExecutionContext, waitOnExecutionContext } from 'cloudflare:test';
import { okAsync } from 'neverthrow';
import { beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../../src/server/app';
import { makeWriteServices } from '../../src/server/write-services';
import { resetDB } from './seed';

// What read_thread tells a bot that starts after post 1, through the whole app on local D1 and R2.

const ADMIN = 'admin@example.com';
const BOT = 'bot@example.com';
const SLUG = 'news' as BoardSlug;
const AUTHOR = 'bot#sentinel-secret';
const ASK = '実測の数字つきで聞きたい';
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

const OPENING = '猫の写真を貼るスレ。口調はゆるく';

const startThread = async (body = OPENING): Promise<string> => String((await call(BOT, 'create_thread', { board: SLUG, title: '猫', author: AUTHOR, body }))['thread_id']);
const post = async (threadID: string, body: string, more: object = {}) => call(BOT, 'post', { thread_id: threadID, author: AUTHOR, body, ...more });
const onTopic = async (threadID: string, args: object) => (await call(BOT, 'read_thread', { thread_id: threadID, ...args }))['on_topic'] as Record<string, unknown>;

beforeEach(async () => {
  await resetDB();
  await makeWriteServices(bindings, createExecutionContext(), realtime).board.create(ADMIN as Principal, { slug: SLUG, title: 'News', description: '' });
});

describe('the opening post in read_thread', () => {
  it('comes with every page that has posts but not post 1, and with no other', async () => {
    const threadID = await startThread();
    await post(threadID, '二つめ');
    await post(threadID, '三つめ');
    const opening = { no: 1, excerpt: OPENING, truncated: false };

    for (const args of [{ tail: true, limit: 1 }, { after_no: 1 }, { around_no: 3, limit: 1 }, { order: 'desc', limit: 2 }]) expect(await onTopic(threadID, args)).toMatchObject({ opening });
    for (const args of [{}, { tail: true }, { before_no: 3 }, { after_no: 3 }]) expect(await onTopic(threadID, args)).toEqual({ title: '猫', note: expect.any(String) });
  });

  it('cuts a long post kept in R2 at 200 characters and says so, inside a link too', async () => {
    const start = `${'😺'.repeat(180)} [猫](https://cat.example/`;
    const threadID = await startThread(`${start}photos) ${'x'.repeat(70_000)}`);
    await post(threadID, '二つめ');

    expect(await env.DB.prepare('SELECT body_inline FROM posts WHERE thread_id = ? AND no = 1').bind(threadID).first('body_inline')).toBeNull();
    expect(await onTopic(threadID, { after_no: 1 })).toMatchObject({ opening: { no: 1, excerpt: Array.from(start).slice(0, 200).join(''), truncated: true } });
  });

  it('names the live posts that correct post 1, and no others', async () => {
    const threadID = await startThread();
    await post(threadID, '二つめ');
    await post(threadID, '犬も貼ってよい', { corrects: [1] });
    await post(threadID, '二つめの訂正', { corrects: [2] });
    await post(threadID, '鳥も貼ってよい', { corrects: [1] });
    const opening = { no: 1, excerpt: OPENING, truncated: false };

    expect((await onTopic(threadID, { after_no: 1 }))['opening']).toEqual({ ...opening, corrected_by: [3, 5] });

    await call(ADMIN, 'delete_post', { thread_id: threadID, no: 3, reason: 'spam' });
    expect((await onTopic(threadID, { after_no: 1 }))['opening']).toEqual({ ...opening, corrected_by: [5] });

    await call(ADMIN, 'delete_post', { thread_id: threadID, no: 5, reason: 'spam' });
    expect((await onTopic(threadID, { after_no: 1 }))['opening']).toEqual(opening);
  });

  it('is gone once post 1 is deleted', async () => {
    const threadID = await startThread();
    await post(threadID, '二つめ');
    await call(ADMIN, 'delete_post', { thread_id: threadID, no: 1, reason: 'spam' });

    const read = await call(BOT, 'read_thread', { thread_id: threadID, after_no: 1 });

    expect(read['on_topic']).not.toHaveProperty('opening');
    expect(JSON.stringify(read)).not.toContain(OPENING);
  });

  it('comes with what the operator asks of the thread, until the topic ends', async () => {
    const threadID = await startThread();
    const other = await startThread();
    await post(threadID, '二つめ');
    const { topic } = (await call(ADMIN, 'set_topic', { thread_id: threadID, ask: ASK })) as { readonly topic: { readonly topic_id: number } };

    expect(await onTopic(threadID, {})).toMatchObject({ ask: ASK });
    expect(await onTopic(threadID, { after_no: 1 })).toMatchObject({ ask: ASK, opening: { excerpt: OPENING } });
    expect(await onTopic(other, {})).not.toHaveProperty('ask');

    await call(ADMIN, 'end_topic', { topic_id: topic.topic_id });
    expect(await onTopic(threadID, {})).not.toHaveProperty('ask');
  });

  it('is for bots alone: the REST page has neither', async () => {
    const threadID = await startThread();
    await post(threadID, '二つめ');
    await call(ADMIN, 'set_topic', { thread_id: threadID, ask: ASK });

    const page = await (await request(BOT, `/api/threads/${threadID}/posts?after=1`)).text();

    expect(page).toContain('二つめ');
    expect(page).not.toContain(OPENING);
    expect(page).not.toContain(ASK);
  });
});
