// How an MCP answer is read, the same way for every client.

type RPCAnswer = { readonly result?: Readonly<Record<string, unknown>>; readonly error?: unknown };

/** One JSON-RPC message from a JSON or an SSE body. */
export const readMessage = (body: string): RPCAnswer => {
  if (body.startsWith('{')) return JSON.parse(body) as RPCAnswer;
  const data = body.split('\n').findLast((line) => line.startsWith('data: '));
  if (data === undefined) throw new Error(`no message in the answer: ${body.slice(0, 200)}`);
  return JSON.parse(data.slice('data: '.length)) as RPCAnswer;
};

/** All the text a tool answer puts in front of the model. */
export const textOf = (result: Readonly<Record<string, unknown>>): string => {
  const content = Array.isArray(result['content']) ? (result['content'] as readonly { readonly text?: string }[]) : [];
  return content.map(({ text = '' }) => text).join('');
};
