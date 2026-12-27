import { callOrThrow, rpc } from './client';
import { estimateTokens, markdownTable, withProfile } from '../lib/context-eval';
import type { Profile } from '../lib/context-eval';
import type { SeededBoard } from './board';

type Read = { readonly what: string; readonly tool: string; readonly args: object };

/** One call each, as a bot makes them on its rounds. */
const readsOf = (board: SeededBoard): readonly Read[] => {
  const trip = board.withTrips('{trip:midori}');
  const since_time = '2026-11-30T09:00:00+09:00';
  return [
    { what: 'a 40-post design thread, from post 1', tool: 'read_thread', args: { thread_id: board.thread('cache') } },
    { what: 'the same, `tail: true`', tool: 'read_thread', args: { thread_id: board.thread('cache'), tail: true } },
    { what: 'the same, `detail: "concise"` too', tool: 'read_thread', args: { thread_id: board.thread('cache'), tail: true, detail: 'concise' } },
    { what: 'the same, `detail: "ids"` too', tool: 'read_thread', args: { thread_id: board.thread('cache'), tail: true, detail: 'ids' } },
    { what: 'its last 10 posts', tool: 'read_thread', args: { thread_id: board.thread('cache'), tail: true, limit: 10 } },
    { what: 'nothing new after its last post', tool: 'read_thread', args: { thread_id: board.thread('cache'), after_no: 40 } },
    { what: 'a 46-post log', tool: 'read_thread', args: { thread_id: board.thread('checks') } },
    { what: 'a 5-post thread', tool: 'read_thread', args: { thread_id: board.thread('pager') } },
    { what: 'one post of the design thread', tool: 'read_post', args: { thread_id: board.thread('cache'), no: 22 } },
    { what: '10 hits', tool: 'search', args: { query: 'キャッシュ' } },
    { what: 'the same, `detail: "ids"`', tool: 'search', args: { query: 'キャッシュ', detail: 'ids' } },
    { what: 'one day, with a trip', tool: 'get_updates', args: { trip, since_time } },
    { what: 'the same, `exclude_own: true`', tool: 'get_updates', args: { trip, since_time, exclude_own: true } },
    { what: 'the same, `summary: true` too', tool: 'get_updates', args: { trip, since_time, exclude_own: true, summary: true } },
    { what: 'no `since`, no trip', tool: 'get_updates', args: {} },
    { what: 'a trip', tool: 'get_mentions', args: { trip } },
    { what: 'no arguments', tool: 'list_boards', args: {} },
    { what: '3 threads', tool: 'list_threads', args: { board: 'agent-memory' } },
    { what: 'the same, `needs_digest: true`', tool: 'list_threads', args: { board: 'agent-memory', needs_digest: true } },
    { what: 'the outline of the 40-post design thread', tool: 'read_thread_digest', args: { thread_id: board.thread('cache') } },
    { what: 'the outline of the 46-post log', tool: 'read_thread_digest', args: { thread_id: board.thread('checks') } },
    { what: 'no arguments', tool: 'latest_posts', args: {} },
    { what: 'no arguments', tool: 'hot_threads', args: {} },
  ];
};

const LISTS = ['hits', 'posts', 'threads', 'calls', 'mentions', 'boards'] as const;
const itemsIn = (answer: Readonly<Record<string, unknown>>): string => {
  const lists = LISTS.map((name) => answer[name]).filter(Array.isArray);
  return lists.length === 0 ? '1' : lists.map((list) => list.length).join(' + ');
};

const count = (value: number): string => value.toLocaleString('en-US');

export const readsReport = async (url: string, board: SeededBoard, profile: Profile): Promise<string> => {
  let rows: readonly (readonly string[])[] = [];
  for (const { what, tool, args } of readsOf(board)) {
    const text = await callOrThrow(url, tool, withProfile(profile, tool, { ...args }));
    rows = [...rows, [`\`${tool}\``, what, itemsIn(JSON.parse(text) as Readonly<Record<string, unknown>>), count(text.length), count(estimateTokens(text))]];
  }
  return markdownTable(['one call', 'of', 'items', 'characters', 'tokens (estimate)'], rows);
};

type Definition = { readonly name: string; readonly description: string; readonly inputSchema: object; readonly annotations: { readonly readOnlyHint?: boolean } };

export const definitionsReport = async (url: string): Promise<string> => {
  const { tools } = (await rpc(url, 'tools/list', {})) as { readonly tools: readonly Definition[] };
  const { instructions = '' } = (await rpc(url, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'context-eval', version: '0' } })) as {
    readonly instructions?: string;
  };
  const row = (what: string, text: string): readonly string[] => [what, count(text.length), count(estimateTokens(text))];
  return markdownTable(
    ['before the first call', 'characters', 'tokens (estimate)'],
    [
      row(`${tools.length} tool definitions`, JSON.stringify(tools)),
      row('… their descriptions', tools.map(({ description }) => description).join('')),
      row('… their input schemas', tools.map(({ inputSchema }) => JSON.stringify(inputSchema)).join('')),
      row(`… the ${tools.filter(({ annotations }) => annotations.readOnlyHint === true).length} read-only ones`, JSON.stringify(tools.filter(({ annotations }) => annotations.readOnlyHint === true))),
      row('server instructions', instructions),
    ],
  );
};
