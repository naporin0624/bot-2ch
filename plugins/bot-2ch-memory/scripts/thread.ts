import { createHash } from 'node:crypto';

import type { Past } from './flush-machine.ts';
import type { MCPClient, ToolError } from './mcp.ts';
import { err, ok, type Result } from './result.ts';

export type ThreadRef = { readonly threadID: string; readonly part: number };

export type ThreadCache = {
  readonly get: (key: string) => ThreadRef | null;
  readonly set: (key: string, ref: ThreadRef) => void;
  readonly delete: (key: string) => void;
};

type Listed = { readonly id: string; readonly title: string; readonly state: string };

const LIST_LIMIT = 50;

const baseTitle = (key: string): string => `memory: ${key}`;

const partPrefix = (key: string): string => `${baseTitle(key)} Part`;

export const nextPartTitle = (key: string, part: number): string => `${partPrefix(key)}${part}`;

const titleOf = (key: string, part: number): string => (part === 1 ? baseTitle(key) : nextPartTitle(key, part));

const protocol = (message: string): ToolError => ({ kind: 'protocol', message });

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

const toListed = (value: unknown): Listed | null =>
  isRecord(value) && typeof value['id'] === 'string' && typeof value['title'] === 'string' && typeof value['state'] === 'string'
    ? { id: value['id'], title: value['title'], state: value['state'] }
    : null;

const toListedThreads = (result: unknown): readonly Listed[] | null =>
  isRecord(result) && Array.isArray(result['threads']) ? result['threads'].flatMap((item: unknown) => toListed(item) ?? []) : null;

const partOf = (key: string, title: string): number | null => {
  if (title === baseTitle(key)) return 1;
  const prefix = partPrefix(key);
  const digits = title.startsWith(prefix) ? title.slice(prefix.length) : '';
  const part = /^[0-9]+$/.test(digits) ? Number(digits) : 0;
  return part >= 2 && title === nextPartTitle(key, part) ? part : null;
};

/** open is the only state a post can go to (wire state: open | full | archived; deleted threads are not listed). */
type Part = { readonly threadID: string; readonly part: number; readonly open: boolean };

const toParts = (key: string, threads: readonly Listed[]): readonly Part[] =>
  threads.flatMap((thread) => {
    const part = partOf(key, thread.title);
    return part === null ? [] : [{ threadID: thread.id, part, open: thread.state === 'open' }];
  });

// Two participants can open the same Part; the lower ID breaks the tie so both pick the same thread.
const highest = (parts: readonly Part[]): Part | undefined => [...parts].sort((a, b) => b.part - a.part || (a.threadID < b.threadID ? -1 : 1))[0];

export const sha16 = (text: string): string => createHash('sha256').update(text).digest('hex').slice(0, 16);

// A deleted thread still owns its key (create_thread answers it as a duplicate), so the next one is keyed past it.
const threadKey = (key: string, part: number, past: Past | null): string => `mem-thread-${sha16(key)}-${part}${past?.reason === 'gone' ? `-${sha16(past.threadID)}` : ''}`;

const firstPostBody = (key: string): string => `このスレは ${key} の作業記録です。bot-2ch-memory が書き込みます。`;

const BOARD_TITLE = 'Agent memory';
const BOARD_DESCRIPTION = 'AI エージェントの作業記録。プロジェクトごとに 1 スレッドで、bot-2ch-memory が書き込みます。';

const listParts = async (client: MCPClient, board: string, key: string): Promise<Result<readonly Part[], ToolError>> => {
  const listed = await client.call('list_threads', { board, query: baseTitle(key), sort: 'new', direction: 'desc', limit: LIST_LIMIT });
  if (!listed.ok) return listed;
  const threads = toListedThreads(listed.value);
  return threads === null ? err(protocol('list_threads: no threads array')) : ok(toParts(key, threads));
};

const createThread = async (client: MCPClient, board: string, author: string, key: string, part: number, past: Past | null): Promise<Result<ThreadRef, ToolError>> => {
  const created = await client.call('create_thread', {
    board,
    title: titleOf(key, part),
    author,
    body: firstPostBody(key),
    idempotency_key: threadKey(key, part, past),
  });
  if (!created.ok) return created;
  const threadID = isRecord(created.value) ? created.value['thread_id'] : undefined;
  return typeof threadID === 'string' ? ok({ threadID, part }) : err(protocol('create_thread: no thread_id'));
};

const createBoard = async (client: MCPClient, board: string): Promise<Result<null, ToolError>> => {
  const created = await client.call('create_board', { slug: board, title: BOARD_TITLE, description: BOARD_DESCRIPTION, idempotency_key: `mem-board-${board}` });
  const exists = !created.ok && created.error.kind === 'tool' && created.error.code === 'BOARD_EXISTS';
  return created.ok || exists ? ok(null) : created;
};

const isBoardMissing = (error: ToolError): boolean => error.kind === 'tool' && error.code === 'BOARD_NOT_FOUND';

const withBoard = async <T>(client: MCPClient, board: string, run: () => Promise<Result<T, ToolError>>): Promise<Result<T, ToolError>> => {
  const first = await run();
  if (first.ok || !isBoardMissing(first.error)) return first;
  const created = await createBoard(client, board);
  return created.ok ? run() : created;
};

// The past thread is never picked again, even while a listing still shows it open; it still counts for the next Part's number.
const resolve = async (client: MCPClient, board: string, author: string, key: string, past: Past | null): Promise<Result<ThreadRef, ToolError>> => {
  const parts = await withBoard(client, board, () => listParts(client, board, key));
  if (!parts.ok) return parts;
  const open = highest(parts.value.filter((part) => part.open && part.threadID !== past?.threadID));
  if (open !== undefined) return ok({ threadID: open.threadID, part: open.part });
  const newest = highest(parts.value);
  return withBoard(client, board, () => createThread(client, board, author, key, (newest?.part ?? 0) + 1, past));
};

/** The only place a memory thread is created. Past a full or gone thread the cache is dropped and the board listed again. */
export const ensureThread = async (client: MCPClient, board: string, author: string, key: string, cache: ThreadCache, past: Past | null): Promise<Result<ThreadRef, ToolError>> => {
  if (past !== null) cache.delete(key);
  const cached = past === null ? cache.get(key) : null;
  if (cached !== null) return ok(cached);
  const resolved = await resolve(client, board, author, key, past);
  if (resolved.ok) cache.set(key, resolved.value);
  return resolved;
};
