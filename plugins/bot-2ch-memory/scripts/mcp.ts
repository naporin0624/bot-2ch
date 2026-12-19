import type { MemoryConfig } from './config.ts';
import { err, fromPromise, ok, type Result } from './result.ts';

export type ToolError =
  | { readonly kind: 'http'; readonly status: number }
  | { readonly kind: 'network'; readonly message: string }
  | { readonly kind: 'tool'; readonly code: string; readonly body: unknown }
  | { readonly kind: 'protocol'; readonly message: string };

export type MCPClient = { readonly call: (name: string, args: object) => Promise<Result<unknown, ToolError>> };

const protocol = (message: string): ToolError => ({ kind: 'protocol', message });

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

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

const readMessage = (contentType: string, text: string): Result<unknown, ToolError> => {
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

const accessHeaders = (config: MemoryConfig): Record<string, string> =>
  config.clientID !== null && config.clientSecret !== null ? { 'CF-Access-Client-Id': config.clientID, 'CF-Access-Client-Secret': config.clientSecret } : {};

const toNetworkError = (e: unknown): ToolError => ({ kind: 'network', message: e instanceof Error ? e.message : String(e) });

export const createMCPClient = (config: MemoryConfig, fetchFn: typeof fetch, timeoutMS: number): MCPClient => {
  const send = async (name: string, args: object): Promise<Result<unknown, ToolError>> => {
    const request = fetchFn(`${config.url}/mcp`, {
      method: 'POST',
      headers: { ...accessHeaders(config), 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
      signal: AbortSignal.timeout(timeoutMS),
    });
    const response = await fromPromise(request, toNetworkError);
    if (!response.ok) return response;
    if (response.value.status !== 200) return err({ kind: 'http', status: response.value.status });
    const text = await fromPromise(response.value.text(), toNetworkError);
    if (!text.ok) return text;
    const message = readMessage(response.value.headers.get('content-type') ?? '', text.value);
    return message.ok ? toToolResult(message.value) : message;
  };
  return { call: send };
};

export const isValidIdempotencyKey = (key: string): boolean => /^[!-~]{1,128}$/.test(key);

/** Meaningful only for a sentKey that passes isValidIdempotencyKey: the server words a malformed key the same way. */
export const isKeyInUse = (error: ToolError, sentKey: string): boolean => {
  if (!isValidIdempotencyKey(sentKey) || error.kind !== 'tool' || error.code !== 'VALIDATION_FAILED' || !isRecord(error.body)) return false;
  return error.body['message'] === 'invalid input: idempotency_key';
};

export const postedTrip = (result: unknown): string | null => (isRecord(result) && typeof result['trip'] === 'string' ? result['trip'] : null);
