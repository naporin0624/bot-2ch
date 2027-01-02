import type { DomainError } from '@bot-2ch/domain/errors';
import type { Principal, ThreadID } from '@bot-2ch/domain/model';
import type { PostKey } from '@bot-2ch/domain/question';
import type { CallToolResult, StandardSchemaWithJSON, ToolAnnotations } from '@modelcontextprotocol/server';
import type { ResultAsync } from 'neverthrow';
import type { z } from 'zod';
import { toValidationError } from '@bot-2ch/domain/schemas';
import type { RealtimeSignal, Services } from '../services/types';
import { toolError, toolJson } from './tool-result';

export type ToolContext = {
  readonly services: Services;
  readonly principal: Principal;
  readonly waitUntil: (promise: Promise<unknown>) => void;
  /** Spends one search from the caller's SEARCH_RATE_LIMITER bucket (the one /api/search spends). */
  readonly allowSearch: () => Promise<boolean>;
  /** Spends one read from the caller's READ_RATE_LIMITER bucket; buildMcpServer asks it, a tool never has to. */
  readonly allowRead: () => Promise<boolean>;
};

export type Tool = {
  readonly name: string;
  readonly title: string;
  readonly description: string;
  readonly annotations: ToolAnnotations;
  readonly inputSchema: StandardSchemaWithJSON;
  readonly handle: (ctx: ToolContext, args: unknown) => Promise<CallToolResult>;
};

type ToolDefinition<Schema extends z.ZodType> = Omit<Tool, 'inputSchema' | 'handle'> & {
  readonly input: Schema;
  readonly run: (ctx: ToolContext, args: z.output<Schema>) => Promise<CallToolResult>;
};

/** MCP reads a schema without `$schema` as 2020-12, which is what zod writes. */
const withoutDialect = (schema: Record<string, unknown>): Record<string, unknown> => Object.fromEntries(Object.entries(schema).filter(([key]) => key !== '$schema'));

// The SDK validates inputSchema itself and answers in its own words. Advertise the full JSON Schema but
// let every value through, so the tool's own zod check answers in the §8.1 shape naming the bad fields.
const advertise = (schema: z.ZodType): StandardSchemaWithJSON => {
  const { jsonSchema, ...standard } = schema['~standard'];
  return { '~standard': { ...standard, jsonSchema: { ...jsonSchema, input: (options) => withoutDialect(jsonSchema.input(options)) }, validate: (value: unknown) => ({ value }) } };
};

export const defineTool = <Schema extends z.ZodType>({ input, run, ...meta }: ToolDefinition<Schema>): Tool => ({
  ...meta,
  inputSchema: advertise(input),
  handle: async (ctx, args) => {
    const parsed = input.safeParse(args);
    return parsed.success ? run(ctx, parsed.data) : toolError(toValidationError(parsed.error));
  },
});

/** The tool handler's one `.match`: ok → JSON payload, err → `isError` with a hint. */
export const respond = async <T, E extends DomainError>(result: ResultAsync<T, E>, toWire: (value: T) => object): Promise<CallToolResult> =>
  result.match((value) => toolJson(toWire(value)), toolError);

/** Signals go out after the write (design spec §8.2); a lost one is recovered by the UI's periodic pull. */
export const notifyAfterWrite = (ctx: ToolContext, signal: RealtimeSignal): void => {
  ctx.waitUntil(
    ctx.services.realtime.notify(signal).match(
      () => undefined,
      (error) => console.error('[mcp] realtime.notify failed', signal.kind, error),
    ),
  );
};

/** Open pages read these posts again: their links to other posts or threads changed. */
export const notifyRelinked = (ctx: ToolContext, posts: readonly PostKey[]): void => {
  for (const { threadID, no } of posts) notifyAfterWrite(ctx, { kind: 'postRelinked', threadID, no });
};

/** `post` returns no Thread, so the board room's threadBumped carries the thread as read after the commit. */
export const notifyBumped = (ctx: ToolContext, threadID: ThreadID): void => {
  ctx.waitUntil(
    ctx.services.thread.get(threadID).match(
      (thread) => notifyAfterWrite(ctx, { kind: 'threadBumped', thread }),
      (error) => console.error('[mcp] threadBumped skipped', threadID, error),
    ),
  );
};
