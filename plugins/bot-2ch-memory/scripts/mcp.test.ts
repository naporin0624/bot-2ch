import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { nodeFS } from './platform-node.ts';
import { createTokenSource, type TokenSource } from './access-token.ts';
import type { MemoryConfig } from './config.ts';
import { createDirectClient, createMCPClient, createPortalClient, isKeyInUse, isValidIdempotencyKey, postedTrip, writtenNo, type MCPClient, type ToolError } from './mcp.ts';
import { FAKE_ENDPOINTS, FAKE_ISSUER, FAKE_PORTAL_URL, type IssuedTokens } from './oauth.fixture.ts';
import { authFileOf, EXPIRY_MARGIN_MS, loadPortalAuth, savePortalAuth, type PortalAuth } from './oauth-store.ts';
import { settlingFetch } from './http-reply.fixture.ts';
import { createFakePortal, delay, type FakePortal } from './portal-mcp.fixture.ts';
import { ok as okResult } from './result.ts';
import { createFileSessionStore, type SessionStore } from './portal-session.ts';
import { isRecord } from './values.ts';

const BOARD = 'https://bbs.example.com';
const config: MemoryConfig = {
  url: BOARD,
  portalURL: null,
  toolPrefix: 'bot2ch_',
  board: 'agent-memory',
  name: 'claude-code',
  summarizer: 'none',
  include: [],
  secret: null,
  legacyServiceToken: false,
};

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

// An answer dropped unread is cancelled, so no half-read socket outlives the hook's run (#59).
describe('answers the clients drop', () => {
  it.each([401, 403, 302, 500])('reads or cancels a direct answer of %i', async (status) => {
    const answers = settlingFetch(status);
    await createDirectClient(BOARD, answers.fetchFn, 1000).call('post', {});
    expect({ answers: answers.answers(), unsettled: answers.unsettled() }).toEqual({ answers: 1, unsettled: 0 });
  });

  it.each([401, 403, 302, 404, 500])('reads or cancels every Portal answer of %i', async (status) => {
    const answers = settlingFetch(status);
    const tokens: TokenSource = { current: async () => okResult({ token: 't', refreshed: false }), renew: async () => okResult('t2'), clientID: async () => 'client-1' };
    const sessions: SessionStore = { load: async () => 'sess-1', save: async () => undefined, clear: async () => undefined };
    await createPortalClient({ portalURL: FAKE_PORTAL_URL, toolPrefix: 'bot2ch_', tokens, sessions, fetchFn: answers.fetchFn, timeoutMS: 1000 }).call('post', {});
    expect(answers.answers()).toBeGreaterThan(0);
    expect(answers.unsettled()).toBe(0);
  });
});

describe('createDirectClient', () => {
  it('posts a tools/call to /mcp without credentials', async () => {
    const { seen, fetchFn } = respondWith(jsonRPC(textResult({ no: 1 })));
    const result = await createDirectClient(BOARD, fetchFn, 1000).call('post', { body: 'x' });
    expect(result).toEqual({ ok: true, value: { no: 1 } });
    expect(seen[0]?.url).toBe('https://bbs.example.com/mcp');
    expect(seen[0]?.init.method).toBe('POST');
    const headers = new Headers(seen[0]?.init.headers);
    expect(headers.get('accept')).toBe('application/json, text/event-stream');
    expect(headers.get('content-type')).toBe('application/json');
    expect(headers.has('CF-Access-Client-Id')).toBe(false);
    expect(headers.has('CF-Access-Client-Secret')).toBe(false);
    expect(headers.has('authorization')).toBe(false);
    expect(JSON.parse(typeof seen[0]?.init.body === 'string' ? seen[0].init.body : '')).toMatchObject({ jsonrpc: '2.0', method: 'tools/call', params: { name: 'post', arguments: { body: 'x' } } });
  });

  it('reads the last data line of an event stream', async () => {
    const body = `event: message\ndata: ${JSON.stringify({ jsonrpc: '2.0', id: 1, result: textResult({ stale: true }) })}\n\nevent: message\ndata: ${JSON.stringify({ jsonrpc: '2.0', id: 1, result: textResult({ no: 2 }) })}\n\n`;
    const { fetchFn } = respondWith(new Response(body, { headers: { 'content-type': 'text/event-stream' } }));
    expect(await createDirectClient(BOARD, fetchFn, 1000).call('post', {})).toEqual({ ok: true, value: { no: 2 } });
  });

  it('reports an event stream without data as a protocol error', async () => {
    const { fetchFn } = respondWith(new Response('event: ping\n\n', { headers: { 'content-type': 'text/event-stream' } }));
    expect(await createDirectClient(BOARD, fetchFn, 1000).call('post', {})).toMatchObject({ ok: false, error: { kind: 'protocol' } });
  });

  it('maps a non-200 status to an http error', async () => {
    const { fetchFn } = respondWith(new Response('busy', { status: 500 }));
    expect(await createDirectClient(BOARD, fetchFn, 1000).call('post', {})).toEqual({ ok: false, error: { kind: 'http', status: 500 } });
  });

  it('never follows a redirect', async () => {
    const { seen, fetchFn } = respondWith(jsonRPC(textResult({ no: 1 })));
    await createDirectClient(BOARD, fetchFn, 1000).call('post', {});
    expect(seen[0]?.init.redirect).toBe('manual');
  });

  it.each([300, 302, 399, 401, 403])('reads %i as Access blocking the call', async (status) => {
    const { fetchFn } = respondWith(new Response(null, { status }));
    expect(await createDirectClient(BOARD, fetchFn, 1000).call('post', {})).toEqual({ ok: false, error: { kind: 'unauthorized', reason: 'accessBlocked' } });
  });

  it.each([201, 299, 400, 402, 404])('reads %i as an http error', async (status) => {
    const { fetchFn } = respondWith(new Response(null, { status }));
    expect(await createDirectClient(BOARD, fetchFn, 1000).call('post', {})).toEqual({ ok: false, error: { kind: 'http', status } });
  });

  it('maps a fetch failure to a network error', async () => {
    const fetchFn: typeof fetch = async () => {
      throw new TypeError('connect refused');
    };
    expect(await createDirectClient(BOARD, fetchFn, 1000).call('post', {})).toEqual({ ok: false, error: { kind: 'network', message: 'connect refused' } });
  });

  it('times out through AbortSignal', async () => {
    const fetchFn: typeof fetch = (_input, init) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'TimeoutError')));
      });
    const result = await createDirectClient(BOARD, fetchFn, 20).call('post', {});
    expect(result).toMatchObject({ ok: false, error: { kind: 'network' } });
  });

  it('maps isError to a tool error with the body code', async () => {
    const body = { code: 'THREAD_FULL', message: 'full', hint: 'h', retryable: false };
    const { fetchFn } = respondWith(jsonRPC(textResult(body, true)));
    expect(await createDirectClient(BOARD, fetchFn, 1000).call('post', {})).toEqual({ ok: false, error: { kind: 'tool', code: 'THREAD_FULL', body } });
  });

  it('maps an isError body that is not JSON to a protocol error', async () => {
    const { fetchFn } = respondWith(jsonRPC({ isError: true, content: [{ type: 'text', text: 'boom' }] }));
    expect(await createDirectClient(BOARD, fetchFn, 1000).call('post', {})).toMatchObject({ ok: false, error: { kind: 'protocol' } });
  });

  it('maps a JSON-RPC error and an empty result to protocol errors', async () => {
    const rpcError = new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, error: { code: -32601, message: 'no' } }), { headers: { 'content-type': 'application/json' } });
    expect(await createDirectClient(BOARD, respondWith(rpcError).fetchFn, 1000).call('x', {})).toMatchObject({ ok: false, error: { kind: 'protocol' } });
    expect(await createDirectClient(BOARD, respondWith(jsonRPC({ content: [] })).fetchFn, 1000).call('x', {})).toMatchObject({ ok: false, error: { kind: 'protocol' } });
    expect(await createDirectClient(BOARD, respondWith(new Response('not json')).fetchFn, 1000).call('x', {})).toMatchObject({ ok: false, error: { kind: 'protocol' } });
  });
});

describe('createDirectClient: what each failure says', () => {
  const callWith = (response: Response) => createDirectClient(BOARD, respondWith(response).fetchFn, 1000).call('post', {});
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

  it('turns a thrown non-Error into its string', async () => {
    const fetchFn: typeof fetch = () => Promise.reject('refused');
    expect(await createDirectClient(BOARD, fetchFn, 1000).call('post', {})).toEqual({ ok: false, error: { kind: 'network', message: 'refused' } });
  });

  it('maps a body that fails to read to a network error', async () => {
    const broken = { status: 200, headers: new Headers(), text: () => Promise.reject(new Error('reset')) };
    const fetchFn: typeof fetch = async () => broken as unknown as Response;
    expect(await createDirectClient(BOARD, fetchFn, 1000).call('post', {})).toEqual({ ok: false, error: { kind: 'network', message: 'reset' } });
  });
});

const NOW = 10_000_000;
const FRESH = NOW + EXPIRY_MARGIN_MS + 60_000;

let made: readonly string[] = [];
const freshHome = async (): Promise<string> => {
  const dir = await mkdtemp(join(tmpdir(), 'bot2ch-mcp-'));
  made = [...made, dir];
  return dir;
};
afterEach(async () => {
  for (const dir of made) await rm(dir, { recursive: true, force: true });
  made = [];
});

const authOf = (tokens: IssuedTokens, expiresAtMS: number | null): PortalAuth => ({
  resource: FAKE_PORTAL_URL,
  issuer: FAKE_ISSUER,
  tokenEndpoint: FAKE_ENDPOINTS.token,
  revocationEndpoint: FAKE_ENDPOINTS.revocation,
  clientID: tokens.clientID,
  accessToken: tokens.accessToken,
  refreshToken: tokens.refreshToken,
  expiresAtMS,
});

const setupPortal = async (expiresAtMS: number | null = FRESH) => {
  const portal = createFakePortal();
  const seeded = portal.oauth.seed();
  const home = await freshHome();
  const dataDir = join(home, 'data');
  const file = authFileOf(home);
  await savePortalAuth(nodeFS, file, authOf(seeded, expiresAtMS));
  const tokensOf = (timeoutMS: number): TokenSource => createTokenSource({ fs: nodeFS, file, portalURL: FAKE_PORTAL_URL, fetchFn: portal.fetchFn, now: () => NOW, timeoutMS });
  const sessions = createFileSessionStore(nodeFS, dataDir, FAKE_PORTAL_URL, tokensOf(1000).clientID);
  type ClientOptions = { readonly timeoutMS?: number; readonly store?: SessionStore; readonly fetchFn?: typeof fetch };
  const clientOf = ({ timeoutMS = 1000, store = sessions, fetchFn = portal.fetchFn }: ClientOptions = {}): MCPClient =>
    createPortalClient({ portalURL: FAKE_PORTAL_URL, toolPrefix: 'bot2ch_', tokens: tokensOf(timeoutMS), sessions: store, fetchFn, timeoutMS });
  return { portal, seeded, home, dataDir, file, sessions, clientOf };
};

const toolCalls = (portal: FakePortal) => portal.requestsOf('tools/call');
const refreshes = (portal: FakePortal) => portal.oauth.requestsTo('token').length;
const status = (code: number, headers: Record<string, string> = {}): Response => new Response(null, { status: code, headers });
const unauthorized = { ok: false, error: { kind: 'unauthorized', reason: 'notLoggedIn' } };

describe('createPortalClient', () => {
  it('prefixes the tool name and sends the bearer token and session', async () => {
    const { portal, seeded, sessions, clientOf } = await setupPortal();
    expect(await clientOf().call('post', { body: 'x' })).toEqual({ ok: true, value: { called: 'bot2ch_post' } });
    const [call] = toolCalls(portal);
    expect(call?.body).toEqual({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'bot2ch_post', arguments: { body: 'x' } } });
    expect(call?.token).toBe(seeded.accessToken);
    expect(call?.sessionID).toBe(await sessions.load());
    expect(call?.sessionID).toMatch(/^sess-/);
  });

  it('never follows a redirect on any Portal request', async () => {
    const { portal, clientOf } = await setupPortal();
    await clientOf().call('post', {});
    expect(portal.requests().map((request) => request.redirect)).toEqual(['manual', 'manual', 'manual']);
  });

  it('opens a session once and reuses the saved one on the next client', async () => {
    const { portal, clientOf } = await setupPortal();
    await clientOf().call('post', {});
    await clientOf().call('read_thread', {});
    expect(portal.requestsOf('initialize')).toHaveLength(1);
    expect(portal.requestsOf('notifications/initialized')).toHaveLength(1);
    const [first, second] = toolCalls(portal);
    expect(second?.sessionID).toBe(first?.sessionID);
  });

  it('opens a fresh session after a logout and a login under a new client', async () => {
    const { portal, file, clientOf } = await setupPortal();
    await clientOf().call('post', {});
    const relogin = portal.oauth.seed();
    await savePortalAuth(nodeFS, file, authOf(relogin, FRESH));
    expect(await clientOf().call('post', {})).toEqual({ ok: true, value: { called: 'bot2ch_post' } });
    expect(portal.requestsOf('initialize').map((request) => request.token)).toEqual([expect.any(String), relogin.accessToken]);
    const [first, second] = toolCalls(portal);
    expect(second?.sessionID).not.toBe(first?.sessionID);
    expect(second?.token).toBe(relogin.accessToken);
  });

  it('reopens the session once on 404', async () => {
    const { portal, sessions, clientOf } = await setupPortal();
    await clientOf().call('post', {});
    portal.dropSessions();
    expect(await clientOf().call('post', {})).toEqual({ ok: true, value: { called: 'bot2ch_post' } });
    expect(portal.requestsOf('initialize')).toHaveLength(2);
    expect(toolCalls(portal)).toHaveLength(3);
    expect(portal.liveSessions()).toEqual([await sessions.load()]);
    expect(toolCalls(portal)[2]?.sessionID).toBe(await sessions.load());
  });

  it('stops after one reopen when the Portal keeps answering 404', async () => {
    const { portal, clientOf } = await setupPortal();
    portal.keepDroppingSessions();
    expect(await clientOf().call('post', {})).toEqual({ ok: false, error: { kind: 'http', status: 404 } });
    expect(portal.requestsOf('initialize')).toHaveLength(2);
    expect(toolCalls(portal)).toHaveLength(2);
  });

  it('renews once on 401 and then gives up as unauthorized', async () => {
    const { portal, clientOf } = await setupPortal();
    await clientOf().call('post', {});
    portal.rejectEveryToken();
    expect(await clientOf().call('post', {})).toEqual(unauthorized);
    expect(refreshes(portal)).toBe(1);
    expect(toolCalls(portal)).toHaveLength(3);
  });

  it('calls again with the renewed token and the same session after a 401', async () => {
    const { portal, seeded, clientOf } = await setupPortal();
    await clientOf().call('post', {});
    portal.rejectToken(seeded.accessToken);
    expect(await clientOf().call('post', {})).toEqual({ ok: true, value: { called: 'bot2ch_post' } });
    const [first, rejected, retried] = toolCalls(portal);
    expect(rejected?.token).toBe(seeded.accessToken);
    expect(retried?.token).toBe(portal.oauth.issued()[1]?.accessToken);
    expect(retried?.sessionID).toBe(first?.sessionID);
    expect(portal.requestsOf('initialize')).toHaveLength(1);
  });

  it('renews on a 401 to initialize and opens the session with the new token', async () => {
    const { portal, seeded, clientOf } = await setupPortal();
    portal.rejectToken(seeded.accessToken);
    expect(await clientOf().call('post', {})).toEqual({ ok: true, value: { called: 'bot2ch_post' } });
    const renewed = portal.oauth.issued()[1]?.accessToken;
    expect(portal.requestsOf('initialize').map((request) => request.token)).toEqual([seeded.accessToken, renewed]);
    expect(toolCalls(portal).map((request) => request.token)).toEqual([renewed]);
  });

  it('gives up as unauthorized when initialize answers 401 after the renew too', async () => {
    const { portal, clientOf } = await setupPortal();
    portal.rejectEveryToken();
    expect(await clientOf().call('post', {})).toEqual(unauthorized);
    expect(refreshes(portal)).toBe(1);
    expect(portal.requestsOf('initialize')).toHaveLength(2);
    expect(toolCalls(portal)).toHaveLength(0);
  });

  it('reopens once and renews once in the same call (404, then 401)', async () => {
    const { portal, clientOf } = await setupPortal();
    await clientOf().call('post', {});
    portal.answerNext('tools/call', status(404));
    portal.answerNext('tools/call', status(401));
    expect(await clientOf().call('post', {})).toEqual({ ok: true, value: { called: 'bot2ch_post' } });
    expect(portal.requestsOf('initialize')).toHaveLength(2);
    expect(refreshes(portal)).toBe(1);
    expect(toolCalls(portal)).toHaveLength(4);
  });

  it('opens a new session after a 404 without reading the dropped one back', async () => {
    const { portal, clientOf } = await setupPortal();
    await clientOf().call('post', {});
    portal.answerNext('tools/call', status(404));
    portal.answerNext('initialize', status(401));
    expect(await clientOf().call('post', {})).toEqual({ ok: true, value: { called: 'bot2ch_post' } });
    const [first, dropped, retried] = toolCalls(portal);
    expect(portal.requestsOf('initialize')).toHaveLength(3);
    expect(refreshes(portal)).toBe(1);
    expect(toolCalls(portal)).toHaveLength(3);
    expect(dropped?.sessionID).toBe(first?.sessionID);
    expect(retried?.sessionID).not.toBe(first?.sessionID);
  });

  it('counts the refresh of a near-expiry token, so a 401 to tools/call then ends the call', async () => {
    const { portal, home, clientOf } = await setupPortal(NOW);
    await clientOf().call('post', {});
    const auth = await loadPortalAuth(nodeFS, authFileOf(home));
    if (auth === null) throw new Error('the first call left no login');
    await savePortalAuth(nodeFS, authFileOf(home), { ...auth, expiresAtMS: NOW });
    portal.answerNext('tools/call', status(401));
    expect(await clientOf().call('post', {})).toEqual(unauthorized);
    expect(refreshes(portal)).toBe(2);
    expect(toolCalls(portal)).toHaveLength(2);
  });

  it('counts the refresh of a near-expiry token, so a 401 to initialize then ends the call', async () => {
    const { portal, clientOf } = await setupPortal(NOW);
    portal.rejectEveryToken();
    expect(await clientOf().call('post', {})).toEqual(unauthorized);
    expect(refreshes(portal)).toBe(1);
    expect(portal.requestsOf('initialize')).toHaveLength(1);
  });

  it('ends as network, not as logged out, when the refresh of a near-expiry token fails on the way', async () => {
    const { portal, clientOf } = await setupPortal(NOW);
    portal.oauth.intercept('token', async () => status(503));
    expect(await clientOf().call('post', {})).toEqual({ ok: false, error: { kind: 'network', message: 'the token refresh did not finish' } });
    expect(portal.requests()).toEqual([]);
  });

  it('ends as network, not as logged out, when the refresh after a 401 fails on the way', async () => {
    const { portal, seeded, clientOf } = await setupPortal();
    await clientOf().call('post', {});
    portal.rejectToken(seeded.accessToken);
    portal.oauth.intercept('token', async () => {
      throw new TypeError('connect refused');
    });
    expect(await clientOf().call('post', {})).toEqual({ ok: false, error: { kind: 'network', message: 'the token refresh did not finish' } });
    expect(toolCalls(portal)).toHaveLength(2);
  });

  it('reads a tool error through the Portal', async () => {
    const { portal, clientOf } = await setupPortal();
    portal.answerTool(() => ({ isError: true, value: { code: 'THREAD_FULL', message: 'full' } }));
    expect(await clientOf().call('post', {})).toEqual({ ok: false, error: { kind: 'tool', code: 'THREAD_FULL', body: { code: 'THREAD_FULL', message: 'full' } } });
  });

  it('is unauthorized without a login, without calling the Portal', async () => {
    const portal = createFakePortal();
    const home = await freshHome();
    const tokens = createTokenSource({ fs: nodeFS, file: authFileOf(home), portalURL: FAKE_PORTAL_URL, fetchFn: portal.fetchFn, now: () => NOW, timeoutMS: 1000 });
    const client = createPortalClient({
      portalURL: FAKE_PORTAL_URL,
      toolPrefix: 'bot2ch_',
      tokens,
      sessions: createFileSessionStore(nodeFS, home, FAKE_PORTAL_URL, tokens.clientID),
      fetchFn: portal.fetchFn,
      timeoutMS: 1000,
    });
    expect(await client.call('post', {})).toEqual(unauthorized);
    expect(portal.requests()).toEqual([]);
  });

  it('reads a Portal 403 to tools/call as portalDenied, without a refresh', async () => {
    const { portal, clientOf } = await setupPortal();
    portal.answerNext('tools/call', status(403));
    expect(await clientOf().call('post', {})).toEqual({ ok: false, error: { kind: 'unauthorized', reason: 'portalDenied' } });
    expect(refreshes(portal)).toBe(0);
    expect(toolCalls(portal)).toHaveLength(1);
  });

  it.each(['initialize', 'notifications/initialized'] as const)('reads a Portal 403 to %s as portalDenied, without a refresh', async (method) => {
    const { portal, clientOf } = await setupPortal();
    portal.answerNext(method, status(403));
    expect(await clientOf().call('post', {})).toEqual({ ok: false, error: { kind: 'unauthorized', reason: 'portalDenied' } });
    expect(refreshes(portal)).toBe(0);
    expect(portal.requestsOf('initialize')).toHaveLength(1);
    expect(toolCalls(portal)).toHaveLength(0);
  });

  it.each([300, 302, 399])('reads a Portal %i to tools/call as portalDenied, without following it or a refresh', async (code) => {
    const { portal, clientOf } = await setupPortal();
    portal.answerNext('tools/call', status(code, { location: 'https://example.cloudflareaccess.com/cdn-cgi/access/login' }));
    expect(await clientOf().call('post', {})).toEqual({ ok: false, error: { kind: 'unauthorized', reason: 'portalDenied' } });
    expect(refreshes(portal)).toBe(0);
    expect(toolCalls(portal)).toHaveLength(1);
  });

  it.each(['initialize', 'notifications/initialized'] as const)('reads a Portal 302 to %s as portalDenied, without a refresh', async (method) => {
    const { portal, clientOf } = await setupPortal();
    portal.answerNext(method, status(302, { location: 'https://example.cloudflareaccess.com/cdn-cgi/access/login' }));
    expect(await clientOf().call('post', {})).toEqual({ ok: false, error: { kind: 'unauthorized', reason: 'portalDenied' } });
    expect(refreshes(portal)).toBe(0);
    expect(toolCalls(portal)).toHaveLength(0);
  });

  it.each([299, 400, 500])('reads a Portal %i to tools/call as an http error', async (code) => {
    const { portal, clientOf } = await setupPortal();
    portal.answerNext('tools/call', status(code));
    expect(await clientOf().call('post', {})).toEqual({ ok: false, error: { kind: 'http', status: code } });
    expect(toolCalls(portal)).toHaveLength(1);
  });

  it('reads an initialize failure other than 401 as the call result', async () => {
    const { portal, clientOf } = await setupPortal();
    portal.answerNext('initialize', status(503));
    expect(await clientOf().call('post', {})).toEqual({ ok: false, error: { kind: 'http', status: 503 } });
    expect(toolCalls(portal)).toHaveLength(0);
  });

  it('reads a protocol error in a 200 tools/call answer', async () => {
    const { portal, clientOf } = await setupPortal();
    portal.answerNext('tools/call', new Response('not json', { status: 200, headers: { 'content-type': 'application/json' } }));
    expect(await clientOf().call('post', {})).toMatchObject({ ok: false, error: { kind: 'protocol' } });
  });

  it('maps a fetch failure on tools/call to a network error', async () => {
    const { portal, clientOf } = await setupPortal();
    const fetchFn: typeof fetch = async (input, init) => {
      if (typeof init?.body === 'string' && init.body.includes('tools/call')) throw new TypeError('reset');
      return portal.fetchFn(input, init);
    };
    expect(await clientOf({ fetchFn }).call('post', {})).toEqual({ ok: false, error: { kind: 'network', message: 'reset' } });
  });

  it('still answers when the session store fails to save or clear', async () => {
    const { portal, clientOf } = await setupPortal();
    const broken: SessionStore = { load: async () => null, save: () => Promise.reject(new Error('disk full')), clear: () => Promise.reject(new Error('disk full')) };
    expect(await clientOf({ store: broken }).call('post', {})).toEqual({ ok: true, value: { called: 'bot2ch_post' } });
    portal.answerNext('tools/call', status(404));
    expect(await clientOf({ store: broken }).call('post', {})).toEqual({ ok: true, value: { called: 'bot2ch_post' } });
  });

  it('saves no session when initialize fails', async () => {
    const { portal, clientOf } = await setupPortal();
    let saved: readonly string[] = [];
    const store: SessionStore = { load: async () => null, save: async (id) => void (saved = [...saved, id]), clear: async () => undefined };
    portal.answerNext('initialize', status(503));
    await clientOf({ store }).call('post', {});
    expect(saved).toEqual([]);
  });

  it('clears the dropped session before it opens the next one', async () => {
    const { portal, sessions, clientOf } = await setupPortal();
    await clientOf().call('post', {});
    let initializesAtClear: readonly number[] = [];
    const store: SessionStore = {
      ...sessions,
      clear: async () => {
        await delay(20, null);
        initializesAtClear = [...initializesAtClear, portal.requestsOf('initialize').length];
        await sessions.clear();
      },
    };
    portal.answerNext('tools/call', status(404));
    expect(await clientOf({ store }).call('post', {})).toEqual({ ok: true, value: { called: 'bot2ch_post' } });
    expect(initializesAtClear).toEqual([1]);
    expect(await sessions.load()).toBe(toolCalls(portal)[2]?.sessionID);
  });

  it('shares one deadline across refresh, initialize and tools/call', async () => {
    const { portal, clientOf } = await setupPortal(NOW);
    portal.oauth.intercept('token', async (request, next) => {
      await delay(120, request.signal);
      return next();
    });
    portal.delayAnswers(120);
    const startedAt = performance.now();
    const result = await clientOf({ timeoutMS: 300 }).call('post', {});
    const elapsed = performance.now() - startedAt;
    expect(refreshes(portal)).toBe(1);
    expect(result).toMatchObject({ ok: false, error: { kind: 'network' } });
    expect(elapsed).toBeLessThan(450);
    expect(toolCalls(portal)).toHaveLength(0);
  });

  it('passes the call deadline to the token source and every Portal request', async () => {
    const { portal, clientOf } = await setupPortal(NOW);
    await clientOf().call('post', {});
    const [refresh] = portal.oauth.requestsTo('token');
    const signals = portal.requests().map((request) => request.signal);
    expect(new Set([refresh?.signal, ...signals]).size).toBe(1);
    expect(refresh?.signal).toBeInstanceOf(AbortSignal);
  });

  it('never puts a token in an error', async () => {
    const outcomes: unknown[] = [];
    const run = async (arrange: (portal: FakePortal) => void, timeoutMS = 1000): Promise<readonly string[]> => {
      const { portal, clientOf } = await setupPortal();
      arrange(portal);
      outcomes.push(await clientOf({ timeoutMS }).call('post', {}));
      return portal.oauth.issued().flatMap((tokens) => [tokens.accessToken, tokens.refreshToken]);
    };
    const secrets = [
      ...(await run((portal) => portal.rejectEveryToken())),
      ...(await run((portal) => portal.keepDroppingSessions())),
      ...(await run((portal) => portal.answerTool(() => ({ isError: true, value: { code: 'X' } })))),
      ...(await run((portal) => portal.answerNext('tools/call', status(500)))),
      ...(await run((portal) => portal.answerNext('tools/call', status(403)))),
      ...(await run((portal) => portal.answerNext('tools/call', status(302, { location: 'https://example.cloudflareaccess.com/' })))),
      ...(await run((portal) => portal.answerNext('initialize', new Response('{', { status: 200, headers: { 'mcp-session-id': 's' } })))),
      ...(await run((portal) => portal.rejectToken(portal.oauth.issued()[0]?.accessToken ?? ''))),
      ...(await run((portal) => portal.delayAnswers(100), 30)),
    ];
    expect(outcomes.filter((outcome) => isRecord(outcome) && outcome['ok'] === true)).toHaveLength(1);
    const text = JSON.stringify(outcomes);
    expect(secrets.length).toBeGreaterThan(0);
    for (const secret of secrets) expect(text).not.toContain(secret);
  });
});

describe('createMCPClient', () => {
  it('calls the board directly without a portal_url', async () => {
    const { seen, fetchFn } = respondWith(jsonRPC(textResult({ no: 1 })));
    const home = await freshHome();
    const client = createMCPClient(config, { fs: nodeFS, home, dataDir: join(home, 'data'), fetchFn, timeoutMS: 1000, now: () => NOW });
    expect(await client.call('post', {})).toEqual({ ok: true, value: { no: 1 } });
    expect(seen.map((request) => request.url)).toEqual(['https://bbs.example.com/mcp']);
    expect(new Headers(seen[0]?.init.headers).has('authorization')).toBe(false);
  });

  it('calls through the Portal with the login in home and the session in the data dir', async () => {
    const portal = createFakePortal();
    const seeded = portal.oauth.seed();
    const home = await freshHome();
    const dataDir = join(home, 'agent-data');
    await savePortalAuth(nodeFS, authFileOf(home), authOf(seeded, NOW));
    const client = createMCPClient({ ...config, portalURL: FAKE_PORTAL_URL, toolPrefix: 'x_' }, { fs: nodeFS, home, dataDir, fetchFn: portal.fetchFn, timeoutMS: 1000, now: () => NOW });
    expect(await client.call('post', {})).toEqual({ ok: true, value: { called: 'x_post' } });
    expect(refreshes(portal)).toBe(1);
    const [call] = toolCalls(portal);
    expect(call?.token).toBe(portal.oauth.issued()[1]?.accessToken);
    expect(JSON.parse(await readFile(join(dataDir, 'portal-session.json'), 'utf8'))).toEqual({ portalURL: FAKE_PORTAL_URL, clientID: seeded.clientID, sessionID: call?.sessionID });
  });

  it('gives the Portal call the timeoutMS deadline', async () => {
    const portal = createFakePortal();
    const home = await freshHome();
    await savePortalAuth(nodeFS, authFileOf(home), authOf(portal.oauth.seed(), FRESH));
    portal.delayAnswers(200);
    const client = createMCPClient({ ...config, portalURL: FAKE_PORTAL_URL }, { fs: nodeFS, home, dataDir: join(home, 'data'), fetchFn: portal.fetchFn, timeoutMS: 50, now: () => NOW });
    expect(await client.call('post', {})).toMatchObject({ ok: false, error: { kind: 'network' } });
  });
});

describe('createMCPClient: a deadline read when each call starts', () => {
  // A fake clock: the time left changes between the two calls.
  const leftOf =
    (left: { ms: number }): (() => number) =>
    () =>
      left.ms;

  it('reads the Portal deadline again for every call', async () => {
    const portal = createFakePortal();
    const home = await freshHome();
    await savePortalAuth(nodeFS, authFileOf(home), authOf(portal.oauth.seed(), FRESH));
    portal.delayAnswers(100);
    const left = { ms: 30 };
    const client = createMCPClient({ ...config, portalURL: FAKE_PORTAL_URL }, { fs: nodeFS, home, dataDir: join(home, 'data'), fetchFn: portal.fetchFn, timeoutMS: leftOf(left), now: () => NOW });
    expect(await client.call('post', {})).toMatchObject({ ok: false, error: { kind: 'network' } });
    left.ms = 1000;
    expect(await client.call('post', {})).toEqual({ ok: true, value: { called: 'bot2ch_post' } });
  });

  it('reads the direct deadline again for every call', async () => {
    const fetchFn: typeof fetch = async (_input, init) => {
      await delay(100, init?.signal ?? null);
      return jsonRPC(textResult({ no: 1 }));
    };
    const home = await freshHome();
    const left = { ms: 30 };
    const client = createMCPClient(config, { fs: nodeFS, home, dataDir: join(home, 'data'), fetchFn, timeoutMS: leftOf(left), now: () => NOW });
    expect(await client.call('post', {})).toMatchObject({ ok: false, error: { kind: 'network' } });
    left.ms = 1000;
    expect(await client.call('post', {})).toEqual({ ok: true, value: { no: 1 } });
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
  it('is true for IDEMPOTENCY_KEY_IN_USE, the code a newer server answers with', () => {
    const inUse = { code: 'IDEMPOTENCY_KEY_IN_USE', message: 'idempotency_key is already used by post T/2', hint: 'h', retryable: false, thread_id: 'T', no: 2 };
    expect(isKeyInUse({ kind: 'tool', code: 'IDEMPOTENCY_KEY_IN_USE', body: inUse }, 'mem-abc')).toBe(true);
    expect(isKeyInUse({ kind: 'tool', code: 'IDEMPOTENCY_KEY_IN_USE', body: null }, 'mem-abc')).toBe(true);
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

describe('writtenNo', () => {
  it('reads the number of the post', () => {
    expect(writtenNo({ no: 1, trip: null, duplicate: false })).toBe(1);
  });
  it.each([null, 'x', {}, { no: 0 }, { no: 1.5 }, { no: '7' }, { no: 7, duplicate: true }])('is null for %j', (result) => {
    expect(writtenNo(result)).toBeNull();
  });
});
