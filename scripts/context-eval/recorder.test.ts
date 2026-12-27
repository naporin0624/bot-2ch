import { createServer } from 'node:http';
import { afterEach, expect, it } from 'vitest';
import { callTool, rpc } from './client';
import { bodyOf, close, listen } from './model';
import { recordedCall, startRecorder } from './recorder';

const TOOLS = [
  { name: 'search', annotations: { readOnlyHint: true } },
  { name: 'post', annotations: { readOnlyHint: false } },
];
const PAGE = { hits: [{ thread_id: 'a', no: 1, excerpt: 'x' }], fallback: 'semantic_off' };

const stops: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const stop of stops.splice(0)) await stop();
});

const setUp = async () => {
  const received: unknown[] = [];
  const board = createServer((request, response) => {
    void (async () => {
      const message = (await bodyOf(request)) as { readonly id: number; readonly params: unknown };
      received.push(message.params);
      const result = { content: [{ type: 'text', text: JSON.stringify(PAGE) }], tools: TOOLS };
      response.writeHead(200, { 'content-type': 'text/event-stream' }).end(`event: message\ndata: ${JSON.stringify({ jsonrpc: '2.0', id: message.id, result })}\n\n`);
    })();
  });
  const recorder = await startRecorder(await listen(board), TOOLS, { search: { limit: 10 } });
  stops.push(recorder.close, async () => close(board));
  return { recorder, url: recorder.url.replace(/\/mcp$/, ''), received };
};

it('passes a read on with the arguments of the profile, and records its answer', async () => {
  const { recorder, url, received } = await setUp();

  await expect(callTool(url, 'search', { query: 'q' })).resolves.toEqual({ isError: false, text: JSON.stringify(PAGE) });

  expect(received).toEqual([{ name: 'search', arguments: { query: 'q', limit: 10 } }]);
  expect(recorder.take()).toEqual({
    listed: false,
    calls: [{ tool: 'search', args: { query: 'q', limit: 10 }, chars: JSON.stringify(PAGE).length, refused: false, fallback: true, posts: [{ thread_id: 'a', no: 1 }] }],
  });
  expect(recorder.take()).toEqual({ listed: false, calls: [] });
});

it('refuses a write without sending it, and an unknown tool too', async () => {
  const { recorder, url, received } = await setUp();

  await expect(callTool(url, 'post', { body: 'x' })).resolves.toMatchObject({ isError: true });
  await expect(callTool(url, 'other', {})).resolves.toMatchObject({ isError: true });

  expect(received).toEqual([]);
  expect(recorder.take().calls.map(({ tool, refused }) => [tool, refused])).toEqual([
    ['post', true],
    ['other', true],
  ]);
});

it('notes that the tools were listed', async () => {
  const { recorder, url } = await setUp();
  await rpc(url, 'tools/list', {});
  expect(recorder.take()).toEqual({ listed: true, calls: [] });
});

it('records an answer that is not JSON', () => {
  expect(recordedCall('search', {}, { isError: true, content: [{ type: 'text', text: 'broken' }] })).toEqual({ tool: 'search', args: {}, chars: 6, refused: true, fallback: false, posts: [] });
});
