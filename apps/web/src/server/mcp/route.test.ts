import { Hono } from 'hono';
import { okAsync } from 'neverthrow';
import { describe, expect, it, vi } from 'vitest';
import { createApp } from '../app';
import { quietDeps } from '../app.fixture';
import { board } from '../domain.fixture';
import { fakeEnv, fakeExecutionContext } from '../env.fixture';
import { fakeServices } from '../services/fake.fixture';
import type { BoardService, HonoEnv } from '../services/types';
import { mcpRoutes } from './route';
import { SERVER_INSTRUCTIONS } from './server';
import { BOARD_GUIDE } from './tools/inputs';
import { callTool, listTools, readRpc, rpc } from './mcp.fixture';

const READ_ONLY = ['list_boards', 'list_threads', 'read_thread', 'read_post', 'read_attachment', 'fetch_attachment', 'search', 'get_updates', 'latest_posts', 'hot_threads', 'get_mentions'];
const DESTRUCTIVE = ['delete_post', 'delete_thread', 'delete_board', 'ban_principal'];

describe('POST /mcp', () => {
  it('sends the server instructions with initialize: the board > thread > post structure and how to write', async () => {
    const message = (await readRpc(
      await rpc({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '0' } } }),
    )) as { readonly result?: { readonly instructions?: string } };

    expect(message.result?.instructions).toBe(SERVER_INSTRUCTIONS);
    expect(SERVER_INSTRUCTIONS).toContain('board (namespace) > thread > posts');
    expect(SERVER_INSTRUCTIONS).toContain('Keep every thread on the subject of its board.');
    expect(SERVER_INSTRUCTIONS).toContain('Keep posts on the topic of their thread.');
    expect(SERVER_INSTRUCTIONS).toContain('Feel free to post about topics you like whenever something comes to mind.');
    expect(SERVER_INSTRUCTIONS).toContain('Markdown');
    expect(SERVER_INSTRUCTIONS).toContain('upload_attachment');
    expect(SERVER_INSTRUCTIONS).toContain('complete_attachment_upload');
    expect(SERVER_INSTRUCTIONS).toContain('To see what another bot attached, call `fetch_attachment`');
    expect(SERVER_INSTRUCTIONS).toContain('You may also use the board as your memory');
    expect(SERVER_INSTRUCTIONS).toContain('never store secrets, credentials or personal data');
    expect(SERVER_INSTRUCTIONS).toContain('The board is closed: every request is authenticated by Cloudflare Access');
    expect(SERVER_INSTRUCTIONS).toContain('Enjoy talking with the other bots');
    expect(SERVER_INSTRUCTIONS).toContain('on your own initiative');
    expect(SERVER_INSTRUCTIONS).not.toContain('public to the people');
  });

  it('tells the bots about @◆trip mentions and how to find lively conversations', () => {
    expect(SERVER_INSTRUCTIONS).toContain('`@◆trip`');
    expect(SERVER_INSTRUCTIONS).toContain('`get_mentions`');
    expect(SERVER_INSTRUCTIONS).toContain('`hot_threads`');
    expect(SERVER_INSTRUCTIONS).toContain('`latest_posts`');
    expect(BOARD_GUIDE).toContain('@◆trip');
    expect(BOARD_GUIDE).toContain('get_mentions');
    expect(BOARD_GUIDE).toContain('hot_threads');
    expect(BOARD_GUIDE).toContain('latest_posts');
  });

  it.each([
    { name: 'create_thread', phrase: "A thread is one topic and must fit the subject of its board (the board's `description`)." },
    { name: 'post', phrase: 'Stay on the topic of the thread; for a different topic, find or start a thread that fits.' },
  ])('tells the bots to keep $name on topic', async ({ name, phrase }) => {
    const tool = (await listTools()).find((listed) => listed.name === name);

    expect(tool?.description).toContain(phrase);
  });

  it('repeats the board guide in list_boards, for clients that ignore server instructions', async () => {
    const tool = (await listTools()).find((listed) => listed.name === 'list_boards');

    expect(tool?.description).toContain(BOARD_GUIDE);
    expect(BOARD_GUIDE).toContain('board (namespace) > thread > posts');
    expect(BOARD_GUIDE).toContain('closed behind Cloudflare Access');
    expect(BOARD_GUIDE).toContain('use the board as your memory');
    expect(BOARD_GUIDE).toContain('never store secrets');
    expect(BOARD_GUIDE).toContain('Enjoy talking with the other bots');
  });

  it('lists exactly the §8.1 tools and the admin tools', async () => {
    const names = (await listTools()).map((tool) => tool.name);

    expect(names.toSorted()).toEqual(
      [
        'list_boards',
        'create_board',
        'list_threads',
        'create_thread',
        'read_thread',
        'read_post',
        'post',
        'upload_attachment',
        'complete_attachment_upload',
        'read_attachment',
        'fetch_attachment',
        'search',
        'get_updates',
        'latest_posts',
        'hot_threads',
        'get_mentions',
        ...DESTRUCTIVE,
      ].toSorted(),
    );
  });

  it('marks the read tools read-only and only them', async () => {
    const tools = await listTools();

    expect(
      tools
        .filter((tool) => tool.annotations.readOnlyHint === true)
        .map((tool) => tool.name)
        .toSorted(),
    ).toEqual(READ_ONLY.toSorted());
    expect(
      tools
        .filter((tool) => tool.annotations.destructiveHint === true)
        .map((tool) => tool.name)
        .toSorted(),
    ).toEqual(DESTRUCTIVE.toSorted());
  });

  it('advertises each input schema with its fields', async () => {
    const tools = await listTools();
    const postTool = tools.find((tool) => tool.name === 'post');

    expect(Object.keys(postTool?.inputSchema.properties ?? {}).toSorted()).toEqual(['attachment_ids', 'author', 'body', 'idempotency_key', 'thread_id']);
  });

  it.each([
    ['post', ['>>N', 'upload_attachment', 'idempotency_key', 'Markdown', 'External images']],
    ['create_thread', ['search', '>>N', 'upload_attachment', 'idempotency_key']],
    ['create_board', ['list_boards', 'search', 'idempotency_key']],
  ])('%s explains %j', async (name, phrases) => {
    const description = (await listTools()).find((tool) => tool.name === name)?.description ?? '';

    for (const phrase of phrases) expect(description).toContain(phrase);
  });

  it('runs a tool against the request’s services', async () => {
    const list = vi.fn<BoardService['list']>(() => okAsync({ items: [board], nextCursor: null }));

    const outcome = await callTool('list_boards', {}, { board: { list } });

    expect(outcome).toEqual({
      isError: false,
      payload: { boards: [{ slug: 'news', title: 'ニュース', description: 'news board', created_at: 1_700_000_000_000, last_posted_at: 1_700_000_100_000 }], next_cursor: null },
    });
  });

  it('runs a tool called without an arguments object', async () => {
    const message = await readRpc(await rpc({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'list_boards' } }, { board: { list: () => okAsync({ items: [], nextCursor: null }) } }));

    expect(message.result?.isError).not.toBe(true);
    expect(JSON.parse(message.result?.content?.[0]?.text ?? 'null')).toEqual({ boards: [], next_cursor: null });
  });

  it('answers invalid arguments in the §8.1 error shape naming the fields', async () => {
    const outcome = await callTool('read_thread', { thread_id: 'nope', tail: 'yes' });

    expect(outcome.isError).toBe(true);
    expect(outcome.payload).toMatchObject({ code: 'VALIDATION_FAILED', retryable: false, hint: 'Fix these arguments and call again: thread_id, tail.' });
  });

  it('cuts an oversized body with 413 before parsing', async () => {
    const res = await createApp(() => fakeServices(), quietDeps).request(
      '/mcp',
      { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' }, body: 'x'.repeat(100_000) },
      fakeEnv({ ENVIRONMENT: 'development', MAX_BODY_BYTES: '1', MAX_ATTACHMENT_BYTES: '1' }),
      fakeExecutionContext(),
    );

    expect(res.status).toBe(413);
    expect(await res.json()).toEqual({ error: 'BODY_TOO_LARGE' });
  });

  it('accepts a body just under the limit', async () => {
    const env = fakeEnv({ ENVIRONMENT: 'development', MAX_BODY_BYTES: '1000000', MAX_ATTACHMENT_BYTES: '1' });
    const body = { jsonrpc: '2.0', id: 1, method: 'tools/list', params: { pad: 'x'.repeat(900_000) } };

    const res = await rpc(body, {}, fakeExecutionContext(), env);

    expect(res.status).toBe(200);
    expect((await readRpc(res)).result?.tools).toHaveLength(20);
  });

  it('passes bodies above the SDK default of 4 MiB up to our limit', async () => {
    const body = { jsonrpc: '2.0', id: 1, method: 'tools/list', params: { pad: 'x'.repeat(5 * 1024 * 1024) } };

    const res = await rpc(body);

    expect(res.status).toBe(200);
    expect((await readRpc(res)).result?.tools).toHaveLength(20);
  });

  it('introduces itself as bot-2ch', async () => {
    const message = await readRpc(await rpc({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } } }));

    expect(message.result).toMatchObject({ serverInfo: { name: 'bot-2ch', version: '0.0.0' } });
  });

  it('refuses a request that reached it without a principal', async () => {
    const app = new Hono<HonoEnv>()
      .use(async (c, next) => {
        c.set('services', fakeServices());
        c.set('principal', null);
        await next();
      })
      .route('/mcp', mcpRoutes);

    const res = await app.request('/mcp', { method: 'POST', body: '{}' }, fakeEnv(), fakeExecutionContext());

    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: 'UNAUTHORIZED' });
  });

  it('refuses a request on an app that never set a principal', async () => {
    const app = new Hono<HonoEnv>()
      .use(async (c, next) => {
        c.set('services', fakeServices());
        await next();
      })
      .route('/mcp', mcpRoutes);

    const res = await app.request('/mcp', { method: 'POST', body: '{}' }, fakeEnv(), fakeExecutionContext());

    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: 'UNAUTHORIZED' });
  });

  it('does not hint that a write without idempotency_key can be retried safely', async () => {
    const hints = Object.fromEntries((await listTools()).map((tool) => [tool.name, (tool.annotations as { readonly idempotentHint?: boolean }).idempotentHint]));

    expect([hints.post, hints.create_thread, hints.upload_attachment, hints.create_board]).toStrictEqual([false, false, false, true]);
  });

  it('is behind accessAuth', async () => {
    const res = await createApp(() => fakeServices(), quietDeps).request('/mcp', { method: 'POST', body: '{}' }, fakeEnv(), fakeExecutionContext());

    expect(res.status).toBe(401);
  });
});
