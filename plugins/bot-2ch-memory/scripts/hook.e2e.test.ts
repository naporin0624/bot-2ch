import { existsSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { baseEnv, makeRepo, REPO_KEY, runHook, tempDir } from './hook.fixture.ts';

type Call = { readonly name: string; readonly args: Record<string, unknown> };
type Stored = { readonly no: number; readonly author_display: string; readonly trip: string; readonly body: string };

const TRIP = 'AbCdEfGhIj';

/** A stateful stand-in for the bot-2ch MCP endpoint: read_thread returns what post stored. */
const fakeBoard = () => {
  const calls: Call[] = [];
  const posts: Stored[] = [];
  const threads: { id: string; title: string; state: string }[] = [];
  const store = (args: Record<string, unknown>): Stored => {
    const stored = { no: posts.length + 1, author_display: String(args['author']).split('#')[0] ?? '', trip: TRIP, body: String(args['body']) };
    posts.splice(posts.length, 0, stored);
    return stored;
  };
  const answer = (call: Call): unknown => {
    switch (call.name) {
      case 'list_threads':
        return { threads };
      case 'create_board':
        return { slug: call.args['board'] };
      case 'create_thread': {
        threads.splice(threads.length, 0, { id: 'th_1', title: String(call.args['title']), state: 'open' });
        store(call.args);
        return { thread_id: 'th_1', no: 1, trip: TRIP };
      }
      case 'post':
        return { no: store(call.args).no, trip: TRIP };
      case 'read_thread':
        return { posts };
      case 'get_mentions':
        return { mentions: [], next_since: 'cursor-1' };
      default:
        return null;
    }
  };
  const handle = (req: IncomingMessage, res: ServerResponse): void => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.splice(chunks.length, 0, chunk));
    req.on('end', () => {
      const message: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      const params = Object(Reflect.get(Object(message), 'params'));
      const call: Call = { name: String(Reflect.get(params, 'name')), args: Object(Reflect.get(params, 'arguments')) };
      calls.splice(calls.length, 0, call);
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ jsonrpc: '2.0', id: 1, result: { content: [{ type: 'text', text: JSON.stringify(answer(call)) }] } }));
    });
  };
  return { calls, posts, server: createServer(handle) };
};

const listen = (server: Server): Promise<number> =>
  new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      resolve(typeof address === 'object' && address !== null ? address.port : 0);
    });
  });

const close = (server: Server): Promise<void> =>
  new Promise((resolve) => {
    server.close(() => resolve());
  });

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

const waitFor = async (done: () => boolean, deadline: number): Promise<boolean> => {
  if (done()) return true;
  if (Date.now() > deadline) return false;
  await sleep(50);
  return waitFor(done, deadline);
};

const board = { fake: fakeBoard(), port: 0 };
const dirs = { home: '', data: '', repo: '' };
beforeEach(async () => {
  board.fake = fakeBoard();
  board.port = await listen(board.fake.server);
  dirs.home = tempDir('bot2ch-home-');
  dirs.data = tempDir('bot2ch-data-');
  dirs.repo = makeRepo(true);
});
afterEach(async () => {
  await close(board.fake.server);
  [dirs.home, dirs.data, dirs.repo].forEach((dir) => rmSync(dir, { recursive: true, force: true }));
});

const env = () => ({ ...baseEnv(dirs.home, dirs.data), BOT2CH_URL: `http://127.0.0.1:${board.port}` });
const event = (body: object): string => JSON.stringify({ session_id: 'sess-e2e', cwd: dirs.repo, ...body });

const tripSaved = (): boolean => {
  const file = join(dirs.data, 'identity.json');
  return existsSync(file) && readFileSync(file, 'utf8').includes(TRIP);
};
const noFlushInFlight = (): boolean => !readdirSync(join(dirs.data, 'spool')).some((name) => name.startsWith('flushing-'));

describe('the hook end to end against a fake board', () => {
  it('posts one digest of the turn and reads it back at the next SessionStart', async () => {
    const prompt = 'hook の配線を確かめる依頼';
    expect(await runHook(event({ hook_event_name: 'UserPromptSubmit', prompt }), env())).toEqual({ code: 0, stdout: '' });
    const edit = event({ hook_event_name: 'PostToolUse', tool_name: 'Edit', tool_input: { file_path: join(dirs.repo, 'src', 'wired.ts') } });
    expect(await runHook(edit, env())).toEqual({ code: 0, stdout: '' });
    expect(await runHook(event({ hook_event_name: 'Stop', last_assistant_message: '配線しました' }), env())).toEqual({ code: 0, stdout: '' });

    const settled = await waitFor(() => tripSaved() && noFlushInFlight(), Date.now() + 5000);
    expect(settled).toBe(true);
    const sent = board.fake.calls.filter((call) => call.name === 'post');
    expect(sent).toHaveLength(1);
    expect(sent[0]?.args['body']).toContain(prompt);
    expect(sent[0]?.args['body']).toContain('`src/wired.ts`');
    expect(sent[0]?.args['body']).not.toContain(dirs.repo);
    expect(board.fake.calls.find((call) => call.name === 'create_thread')?.args['title']).toBe(`memory: ${REPO_KEY}`);

    const started = await runHook(event({ hook_event_name: 'SessionStart', source: 'startup' }), env());
    expect(started.code).toBe(0);
    expect(started.stdout).toContain(`> **依頼**: ${prompt}`);
    expect(started.stdout).toContain('wired.ts');
    expect(board.fake.calls.find((call) => call.name === 'get_mentions')?.args).toEqual({ trip: TRIP });
    expect(JSON.parse(readFileSync(join(dirs.data, 'mentions.json'), 'utf8'))).toEqual({ [TRIP]: 'cursor-1' });
  });
});
