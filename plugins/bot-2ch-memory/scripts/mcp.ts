import { createTokenSource, type CurrentToken, type TokenError, type TokenSource } from './access-token.ts';
import type { MemoryConfig } from './config.ts';
import { authFileOf } from './oauth-store.ts';
import { driveCall, type CallEvent, type PendingEffect } from './portal-call.ts';
import { dropBody } from './http-reply.ts';
import type { HttpFetch, HttpReply, PlatformFS } from './platform.ts';
import { createFileSessionStore, openSession, type SessionStore } from './portal-session.ts';
import { err, fromPromise, ok, type Result } from './result.ts';
import { fieldOf, isPostNo, isRecord, timeoutSignal, toIOError } from './values.ts';

export type ToolError =
  | { readonly kind: 'http'; readonly status: number }
  | { readonly kind: 'network'; readonly message: string }
  | { readonly kind: 'tool'; readonly code: string; readonly body: unknown }
  | { readonly kind: 'protocol'; readonly message: string }
  | { readonly kind: 'unauthorized'; readonly reason: 'notLoggedIn' | 'accessBlocked' | 'portalDenied' };

export type MCPClient = { readonly call: (name: string, args: object) => Promise<Result<unknown, ToolError>> };

/** A function is read as each call starts, so the deadline can be the time a hook has left. */
export type Deadline = number | (() => number);

const msOf = (deadline: Deadline): number => (typeof deadline === 'number' ? deadline : deadline());

const protocol = (message: string): ToolError => ({ kind: 'protocol', message });

const parseJSON = (text: string): Result<unknown, ToolError> => {
  try {
    return ok(JSON.parse(text));
  } catch {
    return err(protocol(`not JSON: ${text.slice(0, 200)}`));
  }
};

const lastEventData = (text: string): string | undefined =>
  text
    .split('\n')
    .filter((line) => line.startsWith('data:'))
    .map((line) => line.slice(5).trim())
    .at(-1);

export const readMessage = (contentType: string, text: string): Result<unknown, ToolError> => {
  if (!contentType.includes('text/event-stream')) return parseJSON(text);
  const data = lastEventData(text);
  return data === undefined ? err(protocol('no data in the event stream')) : parseJSON(data);
};

const firstText = (result: Record<string, unknown>): string | null => {
  const first: unknown = Array.isArray(result['content']) ? result['content'][0] : undefined;
  return isRecord(first) && typeof first['text'] === 'string' ? first['text'] : null;
};

const toToolResult = (message: unknown): Result<unknown, ToolError> => {
  if (!isRecord(message)) return err(protocol('response is not an object'));
  const result = message['result'];
  if (!isRecord(result)) return err(protocol(`no result: ${JSON.stringify(message['error'] ?? null).slice(0, 200)}`));
  const text = firstText(result);
  if (text === null) return err(protocol('result has no text content'));
  const body = parseJSON(text);
  if (!body.ok || result['isError'] !== true) return body;
  const code = isRecord(body.value) && typeof body.value['code'] === 'string' ? body.value['code'] : 'UNKNOWN';
  return err({ kind: 'tool', code, body: body.value });
};

export const toNetworkError = (e: unknown): ToolError => ({ kind: 'network', message: e instanceof Error ? e.message : String(e) });

const toolCallBody = (name: string, args: object): string => JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } });

// redirect 'manual': a 3xx is answered, never followed (a Portal redirect would carry the bearer token).
const postToolCall = (fetchFn: HttpFetch, url: string, headers: Readonly<Record<string, string>>, body: string, signal: AbortSignal): Promise<Result<HttpReply, ToolError>> =>
  fromPromise(
    fetchFn(url, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...headers }, body, redirect: 'manual', signal }),
    toNetworkError,
  );

const readToolAnswer = async (response: HttpReply): Promise<Result<unknown, ToolError>> => {
  const text = await fromPromise(response.text(), toNetworkError);
  if (!text.ok) return text;
  const message = readMessage(response.headers.get('content-type') ?? '', text.value);
  return message.ok ? toToolResult(message.value) : message;
};

const isRedirect = (status: number): boolean => status >= 300 && status < 400;

const isAccessAnswer = (status: number): boolean => status === 401 || status === 403 || isRedirect(status);

/** Behind the Portal, a 403 or a redirect to the Access login is Access policy refusing a valid login. */
export const isPortalDenied = (status: number): boolean => status === 403 || isRedirect(status);

const directError = (status: number): ToolError => (isAccessAnswer(status) ? { kind: 'unauthorized', reason: 'accessBlocked' } : { kind: 'http', status });

const directAnswer = async (response: HttpReply): Promise<Result<unknown, ToolError>> => {
  if (response.status === 200) return readToolAnswer(response);
  dropBody(response);
  return err(directError(response.status));
};

/** bot-2ch's own /mcp, stateless and session-less. A 401 / 403 / 3xx there is Access in front of it. */
export const createDirectClient = (boardURL: string, fetchFn: HttpFetch, timeoutMS: Deadline): MCPClient => ({
  call: async (name, args) => {
    const response = await postToolCall(fetchFn, `${boardURL}/mcp`, {}, toolCallBody(name, args), timeoutSignal(msOf(timeoutMS)));
    return response.ok ? directAnswer(response.value) : response;
  },
});

type PortalDeps = {
  readonly portalURL: string;
  readonly toolPrefix: string;
  readonly tokens: TokenSource;
  readonly sessions: SessionStore;
  readonly fetchFn: HttpFetch;
  readonly timeoutMS: number;
};

const answered = (result: Result<unknown, ToolError>): CallEvent => ({ kind: 'answered', result });

const failedTokenEvent = (error: TokenError): CallEvent => (error === 'network' ? { kind: 'refreshFailed' } : { kind: 'notLoggedIn' });

const currentTokenEvent = (current: Result<CurrentToken, TokenError>): CallEvent =>
  current.ok ? { kind: 'token', token: current.value.token, refreshed: current.value.refreshed } : failedTokenEvent(current.error);

const renewedTokenEvent = (renewed: Result<string, TokenError>): CallEvent => (renewed.ok ? { kind: 'token', token: renewed.value, refreshed: true } : failedTokenEvent(renewed.error));

// Only a 401 is the token's fault; portalDenied is Access policy, which a refresh would not change.
const sessionEvent = (opened: Result<string, ToolError>): CallEvent => {
  if (opened.ok) return { kind: 'session', sessionID: opened.value };
  return opened.error.kind === 'unauthorized' && opened.error.reason === 'notLoggedIn' ? { kind: 'unauthorizedAnswer' } : answered(opened);
};

const portalRefusal = (status: number): CallEvent => {
  if (status === 401) return { kind: 'unauthorizedAnswer' };
  if (isPortalDenied(status)) return answered(err({ kind: 'unauthorized', reason: 'portalDenied' }));
  return status === 404 ? { kind: 'sessionMissing' } : answered(err({ kind: 'http', status }));
};

const portalAnswer = async (response: HttpReply): Promise<CallEvent> => {
  if (response.status === 200) return answered(await readToolAnswer(response));
  dropBody(response);
  return portalRefusal(response.status);
};

// A session the store fails to save or clear still serves this call.
const openAndSave = async (deps: PortalDeps, token: string, signal: AbortSignal): Promise<CallEvent> => {
  const opened = await openSession({ portalURL: deps.portalURL, token, fetchFn: deps.fetchFn, timeoutMS: deps.timeoutMS, signal });
  if (opened.ok) await fromPromise(deps.sessions.save(opened.value), toIOError);
  return sessionEvent(opened);
};

const loadOrOpen = async (deps: PortalDeps, token: string, signal: AbortSignal): Promise<CallEvent> => {
  const saved = await deps.sessions.load();
  return saved === null ? openAndSave(deps, token, signal) : { kind: 'session', sessionID: saved };
};

const reopen = async (deps: PortalDeps, token: string, signal: AbortSignal): Promise<CallEvent> => {
  await fromPromise(deps.sessions.clear(), toIOError);
  return openAndSave(deps, token, signal);
};

const callTool = async (deps: PortalDeps, effect: PendingEffect & { readonly kind: 'call' }, body: string, signal: AbortSignal): Promise<CallEvent> => {
  const headers = { authorization: `Bearer ${effect.token}`, 'mcp-session-id': effect.sessionID };
  const response = await postToolCall(deps.fetchFn, deps.portalURL, headers, body, signal);
  return response.ok ? portalAnswer(response.value) : answered(response);
};

const performer =
  (deps: PortalDeps, body: string, signal: AbortSignal) =>
  async (effect: PendingEffect): Promise<CallEvent> => {
    switch (effect.kind) {
      case 'getToken':
        return currentTokenEvent(await deps.tokens.current(signal));
      case 'renew':
        return renewedTokenEvent(await deps.tokens.renew(effect.rejected, signal));
      case 'loadOrOpenSession':
        return loadOrOpen(deps, effect.token, signal);
      case 'reopenSession':
        return reopen(deps, effect.token, signal);
      case 'call':
        return callTool(deps, effect, body, signal);
      default: {
        const _exhaustive: never = effect;
        return _exhaustive;
      }
    }
  };

type PortalClientDeps = Omit<PortalDeps, 'timeoutMS'> & { readonly timeoutMS: Deadline };

/** The MCP Server Portal: bearer + a saved session; timeoutMS is one deadline for the whole call (portal-call.ts). */
export const createPortalClient = (deps: PortalClientDeps): MCPClient => ({
  call: (name, args) => {
    const timeoutMS = msOf(deps.timeoutMS);
    return driveCall(performer({ ...deps, timeoutMS }, toolCallBody(`${deps.toolPrefix}${name}`, args), timeoutSignal(timeoutMS)));
  },
});

type ClientDeps = { readonly fs: PlatformFS; readonly home: string; readonly dataDir: string; readonly fetchFn: HttpFetch; readonly timeoutMS: Deadline; readonly now: () => number };

export const createMCPClient = (config: MemoryConfig, deps: ClientDeps): MCPClient => {
  const { portalURL } = config;
  if (portalURL === null) return createDirectClient(config.url, deps.fetchFn, deps.timeoutMS);
  // The token source's own timeout is a fallback: every Portal call hands it the call's signal.
  const tokens = createTokenSource({ fs: deps.fs, file: authFileOf(deps.home), portalURL, fetchFn: deps.fetchFn, now: deps.now, timeoutMS: msOf(deps.timeoutMS) });
  return createPortalClient({
    portalURL,
    toolPrefix: config.toolPrefix,
    tokens,
    sessions: createFileSessionStore(deps.fs, deps.dataDir, portalURL, tokens.clientID),
    fetchFn: deps.fetchFn,
    timeoutMS: deps.timeoutMS,
  });
};

export const isValidIdempotencyKey = (key: string): boolean => /^[!-~]{1,128}$/.test(key);

/** IDEMPOTENCY_KEY_IN_USE, or (from a server before it) a sole idempotency_key failure of a well-formed sentKey. */
export const isKeyInUse = (error: ToolError, sentKey: string): boolean => {
  if (error.kind !== 'tool') return false;
  if (error.code === 'IDEMPOTENCY_KEY_IN_USE') return true;
  if (!isValidIdempotencyKey(sentKey) || error.code !== 'VALIDATION_FAILED' || !isRecord(error.body)) return false;
  return error.body['message'] === 'invalid input: idempotency_key';
};

export const postedTrip = (result: unknown): string | null => (isRecord(result) && typeof result['trip'] === 'string' ? result['trip'] : null);

/** The number of the post this call wrote. A duplicate is an earlier post under the same key, whose body may differ. */
export const writtenNo = (result: unknown): number | null => {
  const no = fieldOf(result, 'no');
  return isPostNo(no) && fieldOf(result, 'duplicate') !== true ? no : null;
};
