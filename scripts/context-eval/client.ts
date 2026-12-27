import { readMessage, textOf } from '../lib/mcp-answer';

// The MCP calls of the measuring scripts, counted as a client receives them.

export type ToolAnswer = { readonly isError: boolean; readonly text: string };

export const rpc = async (url: string, method: string, params: object, headers: Readonly<Record<string, string>> = {}): Promise<Readonly<Record<string, unknown>>> => {
  const response = await fetch(`${url}/mcp`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...headers },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  });
  const { result, error } = readMessage(await response.text());
  if (result === undefined) throw new Error(`${method}: ${JSON.stringify(error)}`);
  return result;
};

export const callTool = async (url: string, name: string, args: object, headers?: Readonly<Record<string, string>>): Promise<ToolAnswer> => {
  const result = await rpc(url, 'tools/call', { name, arguments: args }, headers);
  return { isError: result['isError'] === true, text: textOf(result) };
};

/** The answer of a call that has to work: a refused one is never a measurement. */
export const callOrThrow = async (url: string, name: string, args: object, headers?: Readonly<Record<string, string>>): Promise<string> => {
  const { isError, text } = await callTool(url, name, args, headers);
  if (isError) throw new Error(`${name} was refused: ${text}`);
  return text;
};
