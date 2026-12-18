---
paths:
  - "apps/web/**/*.{ts,tsx}"
---

# Declarative Data Loading (TanStack Router + Query + Suspense)

Async data MUST be loaded declaratively: route `loader` + TanStack Query + Suspense. Never use `useState` + `useEffect` (or `useRef`) for data fetching.

## Decision Tree

```
Need async data in a component?
├── Page data (SSR) → route loader: queryClient.query(xxxQueryOptions(params))
│                     + useSuspenseQuery(xxxQueryOptions(params)) in a separated child
├── Parameterized data (per thread, per board, per cursor) → queryOptions factory keyed by params
├── New posts arriving (realtime) → WS signal → diff pull → setQueryData (append)
└── Imperative DOM / external wiring only → useEffect with a USEEFFECT_JUSTIFICATION comment
```

## Core Pattern: queryOptions + loader + useSuspenseQuery

One `queryOptions` factory is the single source for the key and the fetcher. The loader (SSR and client navigation) and the component use the same one, so they share the cache.

```ts
// thread/queries.ts
export const threadQueryOptions = (threadID: string) =>
  queryOptions({
    queryKey: ['thread', threadID],
    queryFn: () => fetchThread(threadID), // hono/client; see early-return.md for the status switch
  });
```

```tsx
// routes/$board/$threadId.tsx
export const Route = createFileRoute('/$board/$threadId')({
  loader: ({ context, params }) =>
    context.queryClient.query(threadQueryOptions(params.threadId)),
  component: ThreadPage,
});

// The boundary lives in the parent
const ThreadPage = () => {
  const { threadID } = Route.useParams();
  return (
    <Suspense fallback={<ThreadSkeleton />}>
      <ThreadView threadID={threadID} />
    </Suspense>
  );
};

// thread-view/index.tsx — separated suspending component
const ThreadView = ({ threadID }: { readonly threadID: string }) => {
  const { data: thread } = useSuspenseQuery(threadQueryOptions(threadID));
  return <PostList posts={thread.posts} />;
};
```

The loader API follows [tanstack-router.md](./tanstack-router.md) (`queryClient.query(...)`; `ensureQueryData` on older TanStack Query versions — check the installed version's docs). When a loader needs several queries, `await` them one after another (`Promise.all` is banned by oxlint).

## Parameterized Data: queryOptions Factories

Data that depends on a parameter (thread ID, board slug, cursor, search query) gets a factory that puts **every parameter into the `queryKey`**. Don't build keys by hand at call sites.

```ts
export const threadListQueryOptions = (board: string, sort: ThreadSort) =>
  queryOptions({
    queryKey: ['board', board, 'threads', sort],
    queryFn: () => fetchThreads(board, sort),
  });
```

Search params come from the route's `validateSearch` (coerce `null` there — see [function-arg-types.md](./function-arg-types.md)) and are passed into the factory.

## Realtime: Signal → Pull → Cache

The WebSocket only carries a signal (`{ type: 'posted', threadID, lastNo }`). The body is always pulled over HTTP. The WS is never the source of truth.

- **Thread view**: on a signal with `lastNo > lastSeenNo`, pull `GET /api/threads/:id/posts?after=lastSeenNo` and **append** the result to the cached thread with `queryClient.setQueryData`. Don't `invalidateQueries` the whole thread (it re-fetches every post).
- **Reconnect**: pull `after=lastSeenNo` once on reconnect. A dropped or duplicated signal then cannot lose or double a post.
- **Lists** (board's thread list, etc.): `queryClient.invalidateQueries({ queryKey: ['board', board] })` is fine.

The WS connection itself is a headless client wired up in a `useEffect` (see [headless-app-pattern.md](./headless-app-pattern.md)). The component still reads posts with `useSuspenseQuery`.

## Forbidden Patterns

```tsx
// ❌ FORBIDDEN: useState + useEffect for data fetching
const ThreadView = ({ threadID }: { threadID: string }) => {
  const [thread, setThread] = useState<Thread | undefined>(undefined);
  useEffect(() => {
    fetchThread(threadID).then(setThread);
  }, [threadID]);
};

// ❌ FORBIDDEN: useRef to store an async result
const ThreadView = () => {
  const postsRef = useRef<readonly Post[]>([]);
  useEffect(() => {
    loadPosts().then((posts) => { postsRef.current = posts; });
  }, []);
};

// ❌ FORBIDDEN: keeping realtime posts in local state next to the query
const [newPosts, setNewPosts] = useState<readonly Post[]>([]); // write them into the query cache instead
```

## Separated Component Pattern (Required)

Suspending components MUST be separated from their Suspense boundary. Never call suspending hooks in the same component as the fallback.

```tsx
// ✅ Correct — separated
const BoardThreads = ({ board }: Props) => {
  const { data } = useSuspenseQuery(threadListQueryOptions(board, 'bump')); // suspends
  return <ThreadList threads={data} />;
};

const BoardPage = () => (
  <Suspense fallback={<ThreadListSkeleton />}>
    <BoardThreads board={board} />
  </Suspense>
);

// ❌ Wrong — same component
const BoardPage = () => {
  const { data } = useSuspenseQuery(threadListQueryOptions(board, 'bump')); // the fallback below never shows
  return (
    <Suspense fallback={<ThreadListSkeleton />}>
      <ThreadList threads={data} />
    </Suspense>
  );
};
```

## When useEffect IS Acceptable

Only for **imperative side effects** that cannot be modeled as data:

| Acceptable                  | Example                                         |
| --------------------------- | ----------------------------------------------- |
| DOM manipulation            | `inputRef.current?.focus()`, scroll-to-bottom   |
| External system wiring      | `realtime.subscribe(handleSignal)`              |
| Resource cleanup            | `URL.revokeObjectURL(url)`                      |
| Event listener registration | `document.addEventListener('visibilitychange', ...)` |

Every `useEffect` needs a `// USEEFFECT_JUSTIFICATION: <why this is imperative, not data>` comment (see [react.md](./react.md)).

## Related

- [react.md](./react.md) — useEffect restrictions, subscribing to signals
- [suspense-error-boundary.md](./suspense-error-boundary.md) — Suspense + ErrorBoundary pairing, resetting with TanStack Query
- [tanstack-router.md](./tanstack-router.md) — router setup, loader + `useSuspenseQuery`
- [headless-app-pattern.md](./headless-app-pattern.md) — the realtime client (WS connection, reconnect) wired in through `useEffect` + subscribe
- [async-error-handling.md](./async-error-handling.md) — async handlers and mutations
