import type { Past } from './flush-machine.ts';
import type { MCPClient, ToolError } from './mcp.ts';
import { err, ok, type Result } from './result.ts';
import type { CanPage } from './recall.ts';
import { fieldOf, isRecord, sha16 } from './values.ts';

export type ThreadRef = { readonly threadID: string; readonly part: number };

export type ThreadCache = {
  readonly get: (key: string) => Promise<ThreadRef | null>;
  readonly set: (key: string, ref: ThreadRef) => Promise<void>;
  readonly delete: (key: string) => Promise<void>;
};

/** What stands for a project's thread on one board: a slug holds no `#`. */
export const onBoard = (board: string, key: string): string => `${board}#${key}`;

/** The board lists more threads than the lookup reads, and none so far has the exact title. */
export type LookupError = ToolError | { readonly kind: 'listingIncomplete'; readonly message: string };

type Listed = { readonly id: string; readonly title: string; readonly state: string };

const LIST_LIMIT = 50;
// The query matches any title that contains the key's, so the exact one can be pages down. The board allows 30 listings a minute.
const LIST_PAGES = 6;

const baseTitle = (key: string): string => `memory: ${key}`;

const partPrefix = (key: string): string => `${baseTitle(key)} Part`;

export const nextPartTitle = (key: string, part: number): string => `${partPrefix(key)}${part}`;

const titleOf = (key: string, part: number): string => (part === 1 ? baseTitle(key) : nextPartTitle(key, part));

const protocol = (message: string): ToolError => ({ kind: 'protocol', message });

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
const isHigher = (part: Part, best: Part): boolean => part.part > best.part || (part.part === best.part && part.threadID < best.threadID);

const highest = (parts: readonly Part[]): Part | undefined => parts.reduce<Part | undefined>((best, part) => (best === undefined || isHigher(part, best) ? part : best), undefined);

// create_thread answers a known key with the thread made then, on whichever board it is now, so the key names the board.
// A past thread the board does not list (deleted, or moved away) may still own the usual key, so the next one is keyed past it.
// One it lists moves the Part number on, so the usual key is new, or answers another unlisted thread that the next round is past.
const threadKey = (board: string, key: string, part: number, unlisted: string | null): string => `mem-thread-${sha16(onBoard(board, key))}-${part}${unlisted === null ? '' : `-${sha16(unlisted)}`}`;

const unlistedOf = (past: Past | null, parts: readonly Part[]): string | null => (past === null || parts.some((part) => part.threadID === past.threadID) ? null : past.threadID);

const firstPostBody = (key: string): string => `このスレは ${key} の作業記録です。bot-2ch-memory が書き込みます。`;

const BOARD_TITLE = 'Agent memory';
const BOARD_DESCRIPTION = 'AI エージェントの作業記録。プロジェクトごとに 1 スレッドで、bot-2ch-memory が書き込みます。';

type Page = { readonly parts: readonly Part[]; readonly next: string | null };

const listPage = async (client: MCPClient, board: string, key: string, cursor: string | null): Promise<Result<Page, ToolError>> => {
  const listed = await client.call('list_threads', { board, query: baseTitle(key), sort: 'new', direction: 'desc', limit: LIST_LIMIT, ...(cursor === null ? {} : { cursor }) });
  if (!listed.ok) return listed;
  const threads = toListedThreads(listed.value);
  const next = fieldOf(listed.value, 'next_cursor');
  return threads === null ? err(protocol('list_threads: no threads array')) : ok({ parts: toParts(key, threads), next: typeof next === 'string' ? next : null });
};

type Progress = { readonly parts: readonly Part[]; readonly pages: number; readonly cursor: string | null };

// Newest first: a part already found is newer than any on the pages left, so only a lookup without one is incomplete.
const listFrom = async (client: MCPClient, board: string, key: string, canPage: CanPage, { parts, pages, cursor }: Progress): Promise<Result<readonly Part[], LookupError>> => {
  const page = await listPage(client, board, key, cursor);
  if (!page.ok) return page;
  const found = [...parts, ...page.value.parts];
  if (page.value.next === null) return ok(found);
  if (pages < LIST_PAGES && canPage()) return listFrom(client, board, key, canPage, { parts: found, pages: pages + 1, cursor: page.value.next });
  return found.length > 0 ? ok(found) : err({ kind: 'listingIncomplete', message: `thread lookup: no exact title in ${pages} pages of list_threads, and more are left` });
};

const listParts = async (client: MCPClient, board: string, key: string, canPage: CanPage): Promise<Result<readonly Part[], LookupError>> =>
  listFrom(client, board, key, canPage, { parts: [], pages: 1, cursor: null });

// A flush has the time: every call has a deadline of its own, or the run's.
const always: CanPage = () => true;

const createThread = async (client: MCPClient, board: string, author: string, key: string, part: number, unlisted: string | null): Promise<Result<ThreadRef, ToolError>> => {
  const created = await client.call('create_thread', {
    board,
    title: titleOf(key, part),
    author,
    body: firstPostBody(key),
    idempotency_key: threadKey(board, key, part, unlisted),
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

const isBoardMissing = (error: LookupError): boolean => error.kind === 'tool' && error.code === 'BOARD_NOT_FOUND';

const withBoard = async <T>(client: MCPClient, board: string, run: () => Promise<Result<T, LookupError>>): Promise<Result<T, LookupError>> => {
  const first = await run();
  if (first.ok || !isBoardMissing(first.error)) return first;
  const created = await createBoard(client, board);
  return created.ok ? run() : created;
};

/** Anybody can open a Part with rules, and there may be several: past one that refused, only a new Part is sure to take the record. */
const canTake = (part: Part, past: Past | null): boolean => past?.reason !== 'refused' && part.threadID !== past?.threadID;

// The past thread is never picked again, even while a listing still shows it open; it still counts for the next Part's number.
const resolve = async (client: MCPClient, board: string, author: string, key: string, past: Past | null): Promise<Result<ThreadRef, LookupError>> => {
  const parts = await withBoard(client, board, () => listParts(client, board, key, always));
  if (!parts.ok) return parts;
  const open = highest(parts.value.filter((part) => part.open && canTake(part, past)));
  if (open !== undefined) return ok({ threadID: open.threadID, part: open.part });
  const newest = highest(parts.value);
  return withBoard(client, board, () => createThread(client, board, author, key, (newest?.part ?? 0) + 1, unlistedOf(past, parts.value)));
};

/** A memory thread the board lists for the key, and whether a post can still go to it. */
export type FoundThread = ThreadRef & { readonly open: boolean };

/** The newest part of the key's thread, read from the listing alone: a missing board is none, and nothing is made. canPage is asked before each further page. */
export const findThread = async (client: MCPClient, board: string, key: string, canPage: CanPage): Promise<Result<FoundThread | null, LookupError>> => {
  const parts = await listParts(client, board, key, canPage);
  if (!parts.ok) return isBoardMissing(parts.error) ? ok(null) : parts;
  const newest = highest(parts.value);
  return ok(newest === undefined ? null : { threadID: newest.threadID, part: newest.part, open: newest.open });
};

/** The only place a memory thread is created. Past a thread that took no post the cache is dropped and the board listed again. */
export const ensureThread = async (client: MCPClient, board: string, author: string, key: string, cache: ThreadCache, past: Past | null): Promise<Result<ThreadRef, LookupError>> => {
  if (past !== null) await cache.delete(key);
  const cached = past === null ? await cache.get(key) : null;
  if (cached !== null) return ok(cached);
  const resolved = await resolve(client, board, author, key, past);
  if (resolved.ok) await cache.set(key, resolved.value);
  return resolved;
};
