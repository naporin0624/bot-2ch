import { describe, expect, it } from 'vitest';

import type { MemoryConfig } from './config.ts';
import { createMCPClient, isKeyInUse, isValidIdempotencyKey, postedTrip, type ToolError } from './mcp.ts';

const config: MemoryConfig = { url: 'https://bbs.example.com', clientID: 'id', clientSecret: 'secret', board: 'agent-memory', name: 'claude-code', summarizer: 'none', include: [], secret: null };
const noAccess: MemoryConfig = { ...config, clientID: null, clientSecret: null };

type Seen = { url: string; init: RequestInit };
const respondWith = (response: Response | (() => Promise<Response>)) => {
  const seen: Seen[] = [];
  const fetchFn: typeof fetch = async (input, init) => {
    seen.push({ url: input instanceof Request ? input.url : input.toString(), init: init ?? {} });
    return typeof response === 'function' ? response() : response.clone();
  };
  return { seen, fetchFn };
};
const jsonRPC = (result: object, status = 200): Response => new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result }), { status, headers: { 'content-type': 'application/json' } });
const textResult = (value: unknown, isError = false): object => ({ isError, content: [{ type: 'text', text: JSON.stringify(value) }] });

describe('createMCPClient', () => {
  it('posts a tools/call to /mcp with the Access headers', async () => {
    const { seen, fetchFn } = respondWith(jsonRPC(textResult({ no: 1 })));
    const result = await createMCPClient(config, fetchFn, 1000).call('post', { body: 'x' });
    expect(result).toEqual({ ok: true, value: { no: 1 } });
    expect(seen[0]?.url).toBe('https://bbs.example.com/mcp');
    expect(seen[0]?.init.method).toBe('POST');
    const headers = new Headers(seen[0]?.init.headers);
    expect(headers.get('accept')).toBe('application/json, text/event-stream');
    expect(headers.get('content-type')).toBe('application/json');
    expect(headers.get('CF-Access-Client-Id')).toBe('id');
    expect(headers.get('CF-Access-Client-Secret')).toBe('secret');
    expect(JSON.parse(typeof seen[0]?.init.body === 'string' ? seen[0].init.body : '')).toMatchObject({ jsonrpc: '2.0', method: 'tools/call', params: { name: 'post', arguments: { body: 'x' } } });
  });

  it('omits the Access headers without a client ID and secret', async () => {
    const { seen, fetchFn } = respondWith(jsonRPC(textResult({})));
    await createMCPClient(noAccess, fetchFn, 1000).call('list_boards', {});
    const headers = new Headers(seen[0]?.init.headers);
    expect(headers.has('CF-Access-Client-Id')).toBe(false);
    expect(headers.has('CF-Access-Client-Secret')).toBe(false);
  });

  it('reads the last data line of an event stream', async () => {
    const body = `event: message\ndata: ${JSON.stringify({ jsonrpc: '2.0', id: 1, result: textResult({ stale: true }) })}\n\nevent: message\ndata: ${JSON.stringify({ jsonrpc: '2.0', id: 1, result: textResult({ no: 2 }) })}\n\n`;
    const { fetchFn } = respondWith(new Response(body, { headers: { 'content-type': 'text/event-stream' } }));
    expect(await createMCPClient(config, fetchFn, 1000).call('post', {})).toEqual({ ok: true, value: { no: 2 } });
  });

  it('reports an event stream without data as a protocol error', async () => {
    const { fetchFn } = respondWith(new Response('event: ping\n\n', { headers: { 'content-type': 'text/event-stream' } }));
    expect(await createMCPClient(config, fetchFn, 1000).call('post', {})).toMatchObject({ ok: false, error: { kind: 'protocol' } });
  });

  it('maps a non-200 status to an http error', async () => {
    const { fetchFn } = respondWith(new Response('denied', { status: 403 }));
    expect(await createMCPClient(config, fetchFn, 1000).call('post', {})).toEqual({ ok: false, error: { kind: 'http', status: 403 } });
  });

  it('maps a fetch failure to a network error', async () => {
    const fetchFn: typeof fetch = async () => {
      throw new TypeError('connect refused');
    };
    expect(await createMCPClient(config, fetchFn, 1000).call('post', {})).toEqual({ ok: false, error: { kind: 'network', message: 'connect refused' } });
  });

  it('times out through AbortSignal', async () => {
    const fetchFn: typeof fetch = (_input, init) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'TimeoutError')));
      });
    const result = await createMCPClient(config, fetchFn, 20).call('post', {});
    expect(result).toMatchObject({ ok: false, error: { kind: 'network' } });
  });

  it('maps isError to a tool error with the body code', async () => {
    const body = { code: 'THREAD_FULL', message: 'full', hint: 'h', retryable: false };
    const { fetchFn } = respondWith(jsonRPC(textResult(body, true)));
    expect(await createMCPClient(config, fetchFn, 1000).call('post', {})).toEqual({ ok: false, error: { kind: 'tool', code: 'THREAD_FULL', body } });
  });

  it('maps an isError body that is not JSON to a protocol error', async () => {
    const { fetchFn } = respondWith(jsonRPC({ isError: true, content: [{ type: 'text', text: 'boom' }] }));
    expect(await createMCPClient(config, fetchFn, 1000).call('post', {})).toMatchObject({ ok: false, error: { kind: 'protocol' } });
  });

  it('maps a JSON-RPC error and an empty result to protocol errors', async () => {
    const rpcError = new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, error: { code: -32601, message: 'no' } }), { headers: { 'content-type': 'application/json' } });
    expect(await createMCPClient(config, respondWith(rpcError).fetchFn, 1000).call('x', {})).toMatchObject({ ok: false, error: { kind: 'protocol' } });
    expect(await createMCPClient(config, respondWith(jsonRPC({ content: [] })).fetchFn, 1000).call('x', {})).toMatchObject({ ok: false, error: { kind: 'protocol' } });
    expect(await createMCPClient(config, respondWith(new Response('not json')).fetchFn, 1000).call('x', {})).toMatchObject({ ok: false, error: { kind: 'protocol' } });
  });
});

describe('createMCPClient: what each failure says', () => {
  const callWith = (response: Response) => createMCPClient(config, respondWith(response).fetchFn, 1000).call('post', {});
  const protocolError = (message: string) => ({ ok: false, error: { kind: 'protocol', message } });

  it('quotes the first 200 characters of a body that is not JSON', async () => {
    expect(await callWith(new Response('x'.repeat(300)))).toEqual(protocolError(`not JSON: ${'x'.repeat(200)}`));
  });

  it('reads the last of three data lines', async () => {
    const line = (no: number): string => `data: ${JSON.stringify({ jsonrpc: '2.0', id: 1, result: textResult({ no }) })}\n\n`;
    expect(await callWith(new Response(`${line(1)}${line(2)}${line(3)}`, { headers: { 'content-type': 'text/event-stream' } }))).toEqual({ ok: true, value: { no: 3 } });
  });

  it('trims padding around a data payload that JSON itself would reject', async () => {
    const payload = JSON.stringify({ jsonrpc: '2.0', id: 1, result: textResult({ no: 4 }) });
    expect(await callWith(new Response(`data:\u00a0${payload}\u00a0\n\n`, { headers: { 'content-type': 'text/event-stream' } }))).toEqual({ ok: true, value: { no: 4 } });
  });

  it('names an event stream without data', async () => {
    expect(await callWith(new Response('event: ping\n\n', { headers: { 'content-type': 'text/event-stream' } }))).toEqual(protocolError('no data in the event stream'));
  });

  it('names a response that is not an object', async () => {
    expect(await callWith(new Response('null', { headers: { 'content-type': 'application/json' } }))).toEqual(protocolError('response is not an object'));
  });

  it('quotes the JSON-RPC error, cut to 200 characters', async () => {
    const rpc = (error: unknown): Response => new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, error }), { headers: { 'content-type': 'application/json' } });
    expect(await callWith(rpc({ code: -32601, message: 'no' }))).toEqual(protocolError('no result: {"code":-32601,"message":"no"}'));
    const long = { message: 'm'.repeat(300) };
    expect(await callWith(rpc(long))).toEqual(protocolError(`no result: ${JSON.stringify(long).slice(0, 200)}`));
    expect(await callWith(new Response(JSON.stringify({ jsonrpc: '2.0', id: 1 })))).toEqual(protocolError('no result: null'));
  });

  it('names a result without a text item first in a content array', async () => {
    expect(await callWith(jsonRPC({ content: { 0: { type: 'text', text: '{"no":1}' } } }))).toEqual(protocolError('result has no text content'));
    expect(await callWith(jsonRPC({ content: [{ type: 'text', text: 5 }] }))).toEqual(protocolError('result has no text content'));
  });

  it('gives an isError body without a string code the code UNKNOWN', async () => {
    expect(await callWith(jsonRPC(textResult(null, true)))).toEqual({ ok: false, error: { kind: 'tool', code: 'UNKNOWN', body: null } });
    expect(await callWith(jsonRPC(textResult({ code: 5 }, true)))).toEqual({ ok: false, error: { kind: 'tool', code: 'UNKNOWN', body: { code: 5 } } });
  });

  it('sends the Access headers only when both the client ID and the secret are set', async () => {
    const only = [
      { ...config, clientSecret: null },
      { ...config, clientID: null },
    ];
    const sent = await Promise.all(
      only.map(async (half) => {
        const { seen, fetchFn } = respondWith(jsonRPC(textResult({})));
        await createMCPClient(half, fetchFn, 1000).call('list_boards', {});
        const headers = new Headers(seen[0]?.init.headers);
        return [headers.has('CF-Access-Client-Id'), headers.has('CF-Access-Client-Secret')];
      }),
    );
    expect(sent).toEqual([
      [false, false],
      [false, false],
    ]);
  });

  it('turns a thrown non-Error into its string', async () => {
    const fetchFn: typeof fetch = () => Promise.reject('refused');
    expect(await createMCPClient(config, fetchFn, 1000).call('post', {})).toEqual({ ok: false, error: { kind: 'network', message: 'refused' } });
  });

  it('maps a body that fails to read to a network error', async () => {
    const broken = { status: 200, headers: new Headers(), text: () => Promise.reject(new Error('reset')) };
    const fetchFn: typeof fetch = async () => broken as unknown as Response;
    expect(await createMCPClient(config, fetchFn, 1000).call('post', {})).toEqual({ ok: false, error: { kind: 'network', message: 'reset' } });
  });
});

describe('isKeyInUse', () => {
  const body = { code: 'VALIDATION_FAILED', message: 'invalid input: idempotency_key', hint: 'Fix these arguments and call again: idempotency_key.', retryable: false };
  const tool = (over: object = {}): ToolError => ({ kind: 'tool', code: 'VALIDATION_FAILED', body: { ...body, ...over } });
  it('is true for the sole idempotency_key failure with a well-formed key', () => {
    expect(isKeyInUse(tool(), 'mem-thread-abc-1')).toBe(true);
  });
  it('is false for a malformed or oversize sent key', () => {
    expect(isKeyInUse(tool(), 'has space')).toBe(false);
    expect(isKeyInUse(tool(), '')).toBe(false);
    expect(isKeyInUse(tool(), 'k'.repeat(129))).toBe(false);
    expect(isKeyInUse(tool(), 'k'.repeat(128))).toBe(true);
  });
  it('is false for multi-field failures, other codes and other kinds', () => {
    expect(isKeyInUse(tool({ message: 'invalid input: body, idempotency_key' }), 'k')).toBe(false);
    expect(isKeyInUse(tool({ message: 'invalid input: body' }), 'k')).toBe(false);
    expect(isKeyInUse({ kind: 'tool', code: 'THREAD_FULL', body }, 'k')).toBe(false);
    expect(isKeyInUse({ kind: 'network', message: 'idempotency_key' }, 'k')).toBe(false);
    expect(isKeyInUse({ kind: 'tool', code: 'VALIDATION_FAILED', body: null }, 'k')).toBe(false);
  });
});

describe('isValidIdempotencyKey', () => {
  it('accepts printable ASCII up to 128 characters', () => {
    expect(isValidIdempotencyKey('!')).toBe(true);
    expect(isValidIdempotencyKey('~')).toBe(true);
    expect(isValidIdempotencyKey('a b')).toBe(false);
    expect(isValidIdempotencyKey('é')).toBe(false);
  });
});

describe('postedTrip', () => {
  it('reads trip from a post / create_thread result (apps/web posts.test.ts shape)', () => {
    expect(postedTrip({ no: 7, author_display: '名無し◆AbCdEfGhIj', trip: 'AbCdEfGhIj', duplicate: false })).toBe('AbCdEfGhIj');
    expect(postedTrip({ thread_id: 't', no: 1, author_display: 'a', trip: 'X', duplicate: true })).toBe('X');
  });
  it('is null without a string trip', () => {
    expect(postedTrip({ no: 1, trip: null })).toBeNull();
    expect(postedTrip({ no: 1 })).toBeNull();
    expect(postedTrip(null)).toBeNull();
    expect(postedTrip('x')).toBeNull();
  });
});
