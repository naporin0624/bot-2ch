---
paths:
  - "packages/**/*.{ts,tsx}"
  - "apps/**/*.{ts,tsx}"
---

# Async Error Handling: void vs async/try-catch

When working with async operations, the choice between `void promiseReturningFn()` and `async` + error handling depends on whether the context can handle errors and whether the async work should be awaitable.

oxlint bans `.then()` / `.catch()` / `.finally()` and `Promise.all` / `race` / `allSettled` / `any`, and `typescript/no-floating-promises` is `deny`. So the old `void x().catch(logError)` form is not available here: async work handles its own errors inside an `async` function, or through neverthrow.

## The Principle

- **`void` is for fire-and-forget in sync-only contexts**: The caller cannot be async and does not care about the result. The function you `void` must handle its own errors inside (try/catch or `ResultAsync.match`).
- **`async` + error handling is for integrated work**: The caller can propagate errors, log them with context, or react to failure.
- **Never `void` just to silence `no-floating-promises`.** The warning is telling you the caller should be async.
- **On Workers, "after the response" work is not fire-and-forget.** It must go through `waitUntil`, never a bare `void` (see below).

## Server Side (Worker / Hono / MCP)

### ResultAsync is the error channel

Services return `ResultAsync<T, E>`. Compose with `andThen` / `map` / `orElse`, and turn the Result into a response only at the edge (the Hono handler or MCP tool handler) with `.match`. Use `.orTee` for logging a failure without changing the flow. Do not wrap Result-returning code in try/catch. Details: the `chaining-neverthrow-results` skill.

```typescript
// ✅ Correct - match at the edge
threadRoutes.get('/:id/posts', async (c) => {
  return c.get('services').thread.readPosts(c.req.param('id'), cursor).match(
    (page) => c.json(page, 200),
    (error) => toErrorResponse(c, error),
  );
});
```

### Work after the response: `waitUntil`

The isolate may be stopped once the response is sent. A bare `void notify()` can be cut off half-way. Hand the promise to `c.executionCtx.waitUntil(...)` (or `ctx.waitUntil` in the Worker entry / queue / DO), and handle the error inside that promise.

```typescript
// ✅ Correct - waitUntil + error handled inside the promise (after the post was written)
c.executionCtx.waitUntil(
  services.realtime.notify(threadID, lastNo).match(
    () => undefined,
    (error) => console.error('[realtime.notify]', error),
  ),
);

// ❌ Forbidden - the isolate may die before this finishes
void services.realtime.notify(threadID, lastNo);

// ❌ Forbidden - nothing handles the rejection
c.executionCtx.waitUntil(notifyOrThrow(threadID, lastNo));
```

### Queue consumers: ack / retry per message

Process messages one by one with `for...of` + `await` (no `Promise.all`), and decide `ack()` / `retry()` per message so that one bad message does not retry the whole batch.

```typescript
// ✅ Correct
export const queue = async (batch: MessageBatch<IndexJob>, env: Env): Promise<void> => {
  const indexer = createIndexer(env);
  for (const message of batch.messages) {
    await indexer.index(message.body).match(
      () => message.ack(),
      (error) => {
        console.error('[index]', message.id, error);
        message.retry();
      },
    );
  }
};
```

### Durable Object handlers are async

`fetch`, `webSocketMessage`, `webSocketClose`, `webSocketError`, and `alarm` are `async` methods. `await` the work inside them. Don't `void` work started from them. An exception thrown from `alarm()` makes the runtime retry the alarm, so throw only when a retry is what you want. Otherwise handle the error and return. (Check the current retry semantics in the Durable Objects docs before relying on them.)

## Client Side (React)

### React handlers: async `useCallback` + try/catch

**FORBIDDEN**: `.then()` / `.catch()` / IIFE in event handlers.
**REQUIRED**: Make the `useCallback` itself async.

```tsx
// ✅ Correct - async useCallback with try/catch
const handlePress = useCallback(async () => {
  try {
    await refetchLatest();
  } catch (error) {
    console.error('[refetchLatest]', error);
  }
}, [refetchLatest]);

// ❌ Forbidden - .then/.catch (also an oxlint error)
const handlePress = useCallback(() => {
  refetchLatest().then(setData).catch(setError);
}, []);

// ❌ Forbidden - IIFE
const handlePress = useCallback(() => {
  void (async () => {
    await refetchLatest();
  })();
}, []);
```

### TanStack Query mutations

- Need to continue after the result (navigate, focus, etc.): `await mutation.mutateAsync(vars)` inside an async handler with try/catch.
- Otherwise: `mutation.mutate(vars, { onError })`. `mutate` does not return a promise, so there is nothing to `void`.

## Sync-Only Contexts

Only when the context truly cannot be async (e.g. `beforeunload`, `visibilitychange`, a WebSocket `onclose` callback that only schedules a reconnect) and the work is not worth propagating:

```typescript
// The voided function handles its own errors
const flushReadPosition = async (): Promise<void> => {
  try {
    await saveReadPosition(threadID, lastSeenNo);
  } catch (error) {
    console.warn('[flushReadPosition]', error);
  }
};

// ✅ Acceptable - sync-only listener, self-handling async function
window.addEventListener('beforeunload', () => {
  void flushReadPosition();
});
```

For unload, prefer a sync API (`navigator.sendBeacon`) when one fits.

## Decision Tree

```
Where does the async work run?
├─ Worker, after the response is sent
│  └─ ctx.waitUntil(promise that handles its own error)   ← never bare void
├─ Hono / MCP handler, DO handler, Queue consumer
│  └─ async + await; ResultAsync → .match at the edge
├─ React handler / subscribe callback that can be async
│  └─ async + try/catch (no void, no .then/.catch, no IIFE)
└─ Sync-only browser callback (beforeunload, ws.onclose)
   └─ Can the work be skipped without affecting the flow?
      ├─ YES → void selfHandlingAsyncFn()
      └─ NO  → move it to an async place and await it there
```

## Common Scenarios

| Scenario                                  | Pattern                                      | Reason                                         |
| ----------------------------------------- | -------------------------------------------- | ---------------------------------------------- |
| Hono route / MCP tool handler             | `async` + `ResultAsync.match`                | The edge turns Results into responses          |
| Realtime notify / index enqueue after write | `c.executionCtx.waitUntil(... .match(...))` | Isolate may stop after the response            |
| Queue consumer                            | `for...of` + `await`, `ack()` / `retry()`    | Per-message retry; no `Promise.all`            |
| DO `fetch` / `webSocketMessage` / `alarm` | `async` method + `await`                     | Runtime awaits the handler; alarm throws retry |
| `useCallback` handler                     | `async` + try/catch                          | Handler can be async; errors affect UI flow    |
| TanStack Query mutation                   | `mutateAsync` + try/catch, or `mutate` + `onError` | Errors handled where the flow continues  |
| `beforeunload` / `ws.onclose`             | `void` a self-handling async function        | Listener is sync; error is non-critical        |

## Checklist

1. **Is this on a Worker after the response?** Use `waitUntil`.
2. **Can the caller be async?** If yes, make it async and handle errors there.
3. **Is it a Result?** Compose it, and `.match` at the edge. No try/catch around it.
4. **Is this truly fire-and-forget in a sync-only browser callback?** `void` a function that handles its own errors.
5. **Am I using `void` just to silence a linter warning?** If yes, refactor.

## Related Rules

- [functional-programming.md](./functional-programming.md#side-effects-placement) — Global side effects must be in root `index.ts`
- [early-return.md](./early-return.md#guard-clauses) — Error handling via guard clauses
- [react.md](./react.md#promise-handling-in-handlers) — React handler rules (jsx-no-bind, async `useCallback`)
- `chaining-neverthrow-results` skill — Result composition and where to `match`
