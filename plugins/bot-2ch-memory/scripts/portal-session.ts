import { isPortalDenied, readMessage, toNetworkError, type ToolError } from './mcp.ts';
import { dropBody } from './http-reply.ts';
import { joinPath } from './path.ts';
import type { HttpFetch, HttpReply, PlatformFS } from './platform.ts';
import { err, fromPromise, ok, type Result } from './result.ts';
import { fieldOf, timeoutSignal, toIOError } from './values.ts';

export type SessionStore = {
  readonly load: () => Promise<string | null>;
  readonly save: (sessionID: string) => Promise<void>;
  readonly clear: () => Promise<void>;
};

// Kept equal to .claude-plugin/plugin.json by portal-session.test.ts.
const CLIENT_VERSION = '0.5.12';
const PROTOCOL_VERSION = '2025-06-18';
const SESSION_FILE = 'portal-session.json';
const DIR_MODE = 0o700;
const FILE_MODE = 0o600;

const parseSessionID = (text: string, portalURL: string, clientID: string): string | null => {
  try {
    const value: unknown = JSON.parse(text);
    const sessionID = fieldOf(value, 'sessionID');
    return fieldOf(value, 'portalURL') === portalURL && fieldOf(value, 'clientID') === clientID && typeof sessionID === 'string' ? sessionID : null;
  } catch {
    return null;
  }
};

// A unique temp renamed over the file: a reader never sees half of it.
const persist = async (fs: PlatformFS, dataDir: string, file: string, body: string): Promise<void> => {
  const temp = joinPath(dataDir, `.portal-session-${crypto.randomUUID()}.tmp`);
  await fs.mkdir(dataDir, { mode: DIR_MODE });
  try {
    await fs.write(temp, body, { mode: FILE_MODE });
    await fs.rename(temp, file);
  } catch (e) {
    await fromPromise(fs.remove(temp), toIOError);
    throw e;
  }
};

/** Each login registers a new client, so a session saved under another clientID (or while logged out) is not loaded. */
export const createFileSessionStore = (fs: PlatformFS, dataDir: string, portalURL: string, clientIDOf: () => Promise<string | null>): SessionStore => {
  const file = joinPath(dataDir, SESSION_FILE);
  return {
    load: async () => {
      const clientID = await clientIDOf();
      const read = await fromPromise(fs.read(file), toIOError);
      return read.ok && clientID !== null ? parseSessionID(new TextDecoder().decode(read.value), portalURL, clientID) : null;
    },
    save: async (sessionID) => persist(fs, dataDir, file, JSON.stringify({ portalURL, clientID: await clientIDOf(), sessionID })),
    clear: async () => {
      await fromPromise(fs.remove(file), toIOError);
    },
  };
};

/** A signal replaces the timeoutMS deadline, so one call can share one deadline across its steps. */
type OpenParams = { readonly portalURL: string; readonly token: string; readonly fetchFn: HttpFetch; readonly timeoutMS: number; readonly signal?: AbortSignal };

/** A 401 is the token's fault; a 403 or a redirect is Access policy. */
const refusalOf = (status: number): ToolError | null => {
  if (status === 401) return { kind: 'unauthorized', reason: 'notLoggedIn' };
  return isPortalDenied(status) ? { kind: 'unauthorized', reason: 'portalDenied' } : null;
};

const post = async (p: OpenParams, sessionID: string | null, body: object): Promise<Result<HttpReply, ToolError>> => {
  const request = p.fetchFn(p.portalURL, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      authorization: `Bearer ${p.token}`,
      ...(sessionID === null ? {} : { 'mcp-session-id': sessionID }),
    },
    body: JSON.stringify(body),
    redirect: 'manual',
    signal: p.signal ?? timeoutSignal(p.timeoutMS),
  });
  const response = await fromPromise(request, toNetworkError);
  if (!response.ok) return response;
  const refusal = refusalOf(response.value.status);
  if (refusal === null) return response;
  dropBody(response.value);
  return err(refusal);
};

const isSuccess = (response: HttpReply): boolean => response.status >= 200 && response.status < 300;

const initializeBody = {
  jsonrpc: '2.0',
  id: 1,
  method: 'initialize',
  params: { protocolVersion: PROTOCOL_VERSION, capabilities: {}, clientInfo: { name: 'bot-2ch-memory', version: CLIENT_VERSION } },
};

const initialize = async (p: OpenParams): Promise<Result<string, ToolError>> => {
  const response = await post(p, null, initializeBody);
  if (!response.ok) return response;
  if (response.value.status !== 200) {
    dropBody(response.value);
    return err({ kind: 'http', status: response.value.status });
  }
  const text = await fromPromise(response.value.text(), toNetworkError);
  if (!text.ok) return text;
  const message = readMessage(response.value.headers.get('content-type') ?? '', text.value);
  if (!message.ok) return message;
  const sessionID = response.value.headers.get('mcp-session-id');
  return sessionID === null || sessionID === '' ? err({ kind: 'protocol', message: 'no mcp-session-id in the initialize response' }) : ok(sessionID);
};

export const openSession = async (p: OpenParams): Promise<Result<string, ToolError>> => {
  const sessionID = await initialize(p);
  if (!sessionID.ok) return sessionID;
  const ack = await post(p, sessionID.value, { jsonrpc: '2.0', method: 'notifications/initialized' });
  if (!ack.ok) return ack;
  // The acknowledgement's body says nothing the session needs.
  dropBody(ack.value);
  return isSuccess(ack.value) ? sessionID : err({ kind: 'http', status: ack.value.status });
};
