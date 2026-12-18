---
paths:
  - "apps/web/src/**/*.{ts,tsx}"
---

# Headless Application Pattern

Build framework-free headless clients with their own state and lifecycle,
then integrate into React via `useEffect` + subscribe.

## Overview

```
┌─────────────────────────────────────────────────────────────┐
│  React Integration Layer                                    │
│  useEffect + subscribe → queryClient.setQueryData /         │
│  invalidateQueries (server data stays in TanStack Query)    │
├─────────────────────────────────────────────────────────────┤
│  Headless Core (framework-free)                             │
│  createXxx(deps) factory / closure state / subscribe()      │
│  sync getters for reads / commands mutate + emit            │
├─────────────────────────────────────────────────────────────┤
│  External Systems                                           │
│  WebSocket to the ThreadRoom DO / timers / fetch            │
└─────────────────────────────────────────────────────────────┘
```

In bot-2ch the main user is the **browser realtime client**: one WebSocket to the thread (or board) Durable Object, carrying signals only (signal + pull, design spec §2.3).

## Why

- **Testability**: Test without React (inject a fake WebSocket factory and fake timers)
- **StrictMode safety**: deferred `terminate` / `cancelTerminate` handles double-mount without reconnecting
- **Separation of concerns**: Connection state and reconnect logic are decoupled from rendering
- **Reusability**: Same core works for the thread view and the board view

## Core Pattern: Factory Function

The connection state is an automaton (`transition` / `fx`, see [state-machines.md](./state-machines.md)). The factory is the **driver**: it holds the current state in one `let`, runs `fx(state)` after each transition, and turns the outcomes of effects back into events.

```typescript
// connection.ts — pure: State, ConnectionEvent, transition, fx (tested as tables)
// client.ts — the driver (the only impure part)

type RealtimeEvent =
  | { readonly type: 'posted'; readonly threadID: string; readonly lastNo: number }
  | { readonly type: 'reconnected' }
  | { readonly type: 'stateChanged'; readonly state: State };

export const createRealtimeClient = (deps: {
  readonly url: string;
  readonly openSocket: (url: string) => WebSocket;
  readonly setTimer: (ms: number, cb: () => void) => () => void; // returns a canceller
}) => {
  // Closure state: the automaton's current state + resources to release
  let state: State = { kind: 'idle' };
  let removers: readonly (() => void)[] = [];
  const subscribers = new Set<(event: RealtimeEvent) => void>();

  const emit = (event: RealtimeEvent): void => {
    for (const cb of subscribers) cb(event);
  };

  const subscribe = (cb: (event: RealtimeEvent) => void): (() => void) => {
    subscribers.add(cb);
    return () => {
      subscribers.delete(cb);
    };
  };

  // Queries (sync getters)
  const getState = (): State => state;

  // Driver: event → transition → run fx(state) → emit
  const dispatch = (event: ConnectionEvent): void => {
    state = transition(state, event);
    for (const effect of fx(state)) run(effect); // run: connect / scheduleRetry / signal; adds to `removers`, dispatches results
    emit({ type: 'stateChanged', state });
  };

  // Commands
  const connect = (): void => dispatch({ kind: 'connectRequested' });

  const dispose = (): void => {
    const closing = removers;
    removers = [];
    for (const remove of closing) remove();
    dispatch({ kind: 'disposed' });
  };

  // run / terminate / cancelTerminate omitted here (see StrictMode Safety)
  return { subscribe, getState, connect, dispose };
};

export type RealtimeClient = ReturnType<typeof createRealtimeClient>;
```

- No `status` / `attempt` / `disposed` flags beside the automaton: reconnect attempts and backoff live in the `State` variants.
- The client holds **connection state and signals only**. It never holds posts. Posts live in the TanStack Query cache.
- On reconnect it emits `reconnected` so the UI pulls `after=lastSeenNo` (a missed signal is recovered by the pull, not by the socket).
- The protocol stays hibernation-friendly: the server sends small JSON signals, the client sends nothing on a timer that would wake the DO (use the DO's auto-response for ping/pong if keep-alive is needed; check the Durable Objects docs).
- Collect listener removers, timers, and in-flight `AbortController`s as in [idempotent-cleanup.md](./idempotent-cleanup.md).

### Lifecycle Methods

| Method            | Role                                                   |
| ----------------- | ------------------------------------------------------ |
| `subscribe`       | Subscribe to events (returns unsubscribe function)     |
| `getXxx`          | Synchronously read current state                       |
| `connect`         | Dispatch the event that opens the WebSocket            |
| `terminate`       | Dispatch `terminateRequested` (teardown deferred via `queueMicrotask`) |
| `cancelTerminate` | Dispatch `terminateCancelled` (StrictMode remount)     |
| `dispose`         | Immediately release resources                          |

## StrictMode Safety

In development React mounts, unmounts, and mounts again. Closing and reopening the WebSocket on every double-mount is wasteful and reorders signals.

A pending teardown is a **state of the automaton**, not a flag beside it:

- `terminate()` dispatches `terminateRequested`. `transition` moves `open` → `{ kind: 'terminating', socket }`, and `fx` returns an effect that schedules `teardownDue` with `queueMicrotask`.
- `cancelTerminate()` (the next mount) dispatches `terminateCancelled`: `terminating` → `open`, so the existing socket is reused. When `teardownDue` arrives in `open`, it is ignored (same state returned, written explicitly).
- `connect()` while `connecting` / `open` is a transition that returns the same state. The hook calls `cancelTerminate()` then `connect()` unconditionally, and the automaton decides; the driver has no `if` on the state.

## React Integration

`useEffect` + subscribe, writing into the TanStack Query cache:

```tsx
export const useThreadStream = (threadID: string) => {
  const queryClient = useQueryClient();
  const client = useRealtimeClient(`/ws/threads/${threadID}`); // one client per thread

  // USEEFFECT_JUSTIFICATION: bridges the headless realtime client (external system) to the query cache
  useEffect(() => {
    client.cancelTerminate();
    client.connect();

    const unsub = client.subscribe(async (event) => {
      switch (event.type) {
        case 'posted':
        case 'reconnected': {
          // pull after=lastSeenNo and append with setQueryData (see declarative-data-loading.md)
          try {
            await appendNewPosts(queryClient, threadID);
          } catch (error) {
            console.error('[useThreadStream]', error);
          }
          break;
        }
        case 'stateChanged':
          break;
      }
    });

    return () => {
      unsub();
      client.terminate();
    };
  }, [client, queryClient, threadID]);
};
```

No Provider or separate store is needed: TanStack Query's `QueryClient` is the store.

## When to Use

| Scenario                                          | Pattern                                                  |
| ------------------------------------------------- | -------------------------------------------------------- |
| Long-lived connection / reconnect / state machine | Headless client (this)                                   |
| Server data (boards, threads, posts)              | TanStack Query ([declarative-data-loading.md](./declarative-data-loading.md)) |
| Simple UI state                                   | `useState`                                               |

Decision criterion: **where does the state live?** Server data is TanStack Query. The headless client only holds connection state and emits signals.

## Testing

Inject mock deps into the factory. No React required.

```typescript
const sockets: FakeWebSocket[] = [];
const client = createRealtimeClient({
  url: '/ws/threads/t1',
  openSocket: (url) => {
    const ws = new FakeWebSocket(url);
    sockets.push(ws); // push is allowed in test files (oxlint override)
    return ws;
  },
  setTimer: (_ms, cb) => {
    cb();
    return () => {};
  },
});

const events: RealtimeEvent[] = [];
const unsub = client.subscribe((e) => events.push(e));

client.connect();
sockets[0]?.receive(JSON.stringify({ type: 'posted', threadID: 't1', lastNo: 5 }));

expect(events).toContainEqual({ type: 'posted', threadID: 't1', lastNo: 5 });

unsub();
client.dispose();
```

## Implementations

| Implementation  | Type            | Location                                   |
| --------------- | --------------- | ------------------------------------------ |
| realtime client (`createStreamDriver`, used by `useThreadStream` / `useBoardStream`) | Headless client | `apps/web/src/realtime/stream-driver.ts`, `apps/web/src/realtime/use-thread-stream.ts`, `apps/web/src/realtime/use-board-stream.ts` |

`transition` and `fx` themselves are tested as tables without the driver (see [state-machines.md](./state-machines.md)). The driver test only checks the order in which effects run.

## Related

- [state-machines.md](./state-machines.md) - The automaton the driver runs
- [react.md](./react.md) - "Subscribe to Signals, Don't Watch Derived State"
- [design-principles.md](./design-principles.md) - Factory DI, CQS, testability principles
- [idempotent-cleanup.md](./idempotent-cleanup.md) - Collecting and releasing listeners / controllers
- [declarative-data-loading.md](./declarative-data-loading.md) - Where server data lives
