import { createServer } from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { readMessage, textOf } from '../lib/mcp-answer';
import { postsShown, withProfile } from '../lib/context-eval';
import type { PostRef, Profile } from '../lib/context-eval';
import { bodyOf, close, listen } from './model';

// Stands between an agent and the measured board, so that every client is counted the same way. It passes messages on,
// fills in the arguments of the profile, and refuses writes: one seeded board serves all the tasks.

type Params = { readonly name?: string; readonly arguments?: Readonly<Record<string, unknown>> };
type Message = { readonly id?: number | string; readonly method?: string; readonly params?: Params };
type Definition = { readonly name: string; readonly annotations?: { readonly readOnlyHint?: boolean } };

export type RecordedCall = {
  readonly tool: string;
  readonly args: Readonly<Record<string, unknown>>;
  readonly chars: number;
  readonly refused: boolean;
  readonly fallback: boolean;
  readonly posts: readonly PostRef[];
};
export type Recorder = {
  readonly url: string;
  /** What came through since the last call of `take`. */
  readonly take: () => { readonly listed: boolean; readonly calls: readonly RecordedCall[] };
  readonly close: () => Promise<void>;
};

const REFUSAL = 'This copy of the board is read-only: nothing can be written to it.';

const parsed = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
};

const isFallback = (answer: unknown): boolean => typeof answer === 'object' && answer !== null && 'fallback' in answer;

export const recordedCall = (tool: string, args: Readonly<Record<string, unknown>>, result: Readonly<Record<string, unknown>>): RecordedCall => {
  const text = textOf(result);
  const answer = parsed(text);
  return { tool, args, chars: text.length, refused: result['isError'] === true, fallback: isFallback(answer), posts: postsShown(answer) };
};

const forward = async (target: string, request: IncomingMessage, message: Message | undefined): Promise<{ readonly status: number; readonly type: string; readonly body: string }> => {
  const { accept = 'application/json, text/event-stream', 'mcp-protocol-version': version } = request.headers;
  const answer = await fetch(`${target}/mcp`, {
    method: request.method ?? 'POST',
    headers: { 'content-type': 'application/json', accept, ...(typeof version === 'string' ? { 'mcp-protocol-version': version } : {}) },
    ...(message === undefined ? {} : { body: JSON.stringify(message) }),
  });
  return { status: answer.status, type: answer.headers.get('content-type') ?? 'application/json', body: await answer.text() };
};

export const startRecorder = async (target: string, tools: readonly Definition[], profile: Profile): Promise<Recorder> => {
  const readOnly = new Set(tools.filter(({ annotations }) => annotations?.readOnlyHint === true).map(({ name }) => name));
  let listed = false;
  let calls: readonly RecordedCall[] = [];

  const callTool = async (request: IncomingMessage, message: Message, { name = '', arguments: given = {} }: Params) => {
    const args = withProfile(profile, name, given);
    if (!readOnly.has(name)) {
      const result = { isError: true, content: [{ type: 'text', text: REFUSAL }] };
      calls = [...calls, recordedCall(name, args, result)];
      return { status: 200, type: 'application/json', body: JSON.stringify({ jsonrpc: '2.0', id: message.id, result }) };
    }
    const answer = await forward(target, request, { ...message, params: { ...message.params, name, arguments: args } });
    const { result = { isError: true } } = readMessage(answer.body);
    calls = [...calls, recordedCall(name, args, result)];
    return answer;
  };

  const respond = async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
    try {
      const message = request.method === 'POST' ? ((await bodyOf(request)) as Message) : undefined;
      listed = listed || message?.method === 'tools/list';
      const answer = message?.method === 'tools/call' ? await callTool(request, message, message.params ?? {}) : await forward(target, request, message);
      response.writeHead(answer.status, { 'content-type': answer.type }).end(answer.body);
    } catch (error) {
      response.writeHead(502).end(String(error));
    }
  };

  const server = createServer((request, response) => void respond(request, response));
  const url = await listen(server);
  const take = () => {
    const taken = { listed, calls };
    listed = false;
    calls = [];
    return taken;
  };
  return { url: `${url}/mcp`, take, close: async () => close(server) };
};
