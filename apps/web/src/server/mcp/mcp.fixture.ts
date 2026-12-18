import { createApp } from '../app';
import { quietDeps } from '../app.fixture';
import { fakeEnv, fakeExecutionContext, type FakeExecutionContext } from '../env.fixture';
import { fakeServices, type ServiceOverrides } from '../services/fake.fixture';

type RpcResponse = { readonly result?: { readonly content?: readonly { readonly text: string }[]; readonly isError?: boolean; readonly tools?: readonly ToolListing[] }; readonly error?: unknown };
export type ToolListing = {
  readonly name: string;
  readonly description: string;
  readonly annotations: { readonly readOnlyHint?: boolean; readonly destructiveHint?: boolean };
  readonly inputSchema: { readonly properties: object };
};

/** The legacy stateless leg may answer as JSON or as one SSE `message` event. */
export const readRpc = async (res: Response): Promise<RpcResponse> => {
  const text = await res.text();
  if (!(res.headers.get('content-type') ?? '').startsWith('text/event-stream')) return JSON.parse(text) as RpcResponse;
  const data = text.split('\n').find((line) => line.startsWith('data: '));
  return JSON.parse(data?.slice('data: '.length) ?? 'null') as RpcResponse;
};

export const rpc = async (body: object, overrides: ServiceOverrides = {}, ctx: FakeExecutionContext = fakeExecutionContext(), env: Env = fakeEnv({ ENVIRONMENT: 'development' })) =>
  createApp(() => fakeServices(overrides), quietDeps).request(
    '/mcp',
    { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' }, body: JSON.stringify(body) },
    env,
    ctx,
  );

export type ToolOutcome = { readonly isError: boolean; readonly payload: unknown };

export const callTool = async (name: string, args: object, overrides: ServiceOverrides = {}, ctx?: FakeExecutionContext): Promise<ToolOutcome> => {
  const message = await readRpc(await rpc({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }, overrides, ctx));
  const text = message.result?.content?.[0]?.text ?? 'null';
  return { isError: message.result?.isError === true, payload: JSON.parse(text) };
};

export const listTools = async (): Promise<readonly ToolListing[]> => (await readRpc(await rpc({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }))).result?.tools ?? [];
