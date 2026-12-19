import type { Agent, MemoryConfig } from './config.ts';
import { readSince } from './cursor.ts';
import { loadIdentity } from './identity.ts';
import type { MCPClient } from './mcp.ts';
import { fetchRecall, renderRecall, type CanPage } from './recall.ts';
import type { ThreadCache } from './thread.ts';

export const SECRET_NOTICE = 'trip の secret を自動で作りました。他のマシンでも同じ◆にするには secret を設定してください。';

export type RecallDeps = {
  readonly config: MemoryConfig;
  readonly agent: Agent;
  readonly key: string;
  readonly dataDir: string;
  readonly client: MCPClient;
  readonly cache: ThreadCache;
  readonly canPage: CanPage;
};

/** cursor is saved only after the text is printed, so a cut-off session start does not skip mentions. */
export type RecallOutput = { readonly text: string; readonly cursor: { readonly trip: string; readonly since: string } | null };

// The thread comes from the cache only: a session start never creates one.
export const recallFor = async (deps: RecallDeps): Promise<RecallOutput> => {
  const identity = await loadIdentity(deps.dataDir, deps.config.secret, deps.agent);
  const trip = identity.ok ? identity.value.trip : null;
  const since = trip === null ? null : await readSince(deps.dataDir, trip);
  const recalled = await fetchRecall(deps.canPage, deps.client, deps.cache.get(deps.key)?.threadID ?? null, trip, since);
  const text = renderRecall({
    posts: recalled.posts,
    mentions: recalled.mentions,
    selfTrip: trip,
    boardURL: deps.config.url,
    notices: identity.ok && identity.value.generated ? [SECRET_NOTICE] : [],
  });
  const next = recalled.nextSince;
  return { text, cursor: trip !== null && next !== null && next !== since ? { trip, since: next } : null };
};
