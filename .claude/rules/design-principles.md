---
paths:
  - "packages/**/*.{ts,tsx}"
  - "apps/**/*.{ts,tsx}"
---

# Software Design Principles

This project follows strict software design principles. The user expects highly testable code that adheres to these guidelines.

## Test-Driven Development (TDD)

Follow t-wada's TDD methodology:

1. **Red**: Write a failing test first that describes the expected behavior
2. **Green**: Write the minimum code necessary to make the test pass
3. **Refactor**: Improve the code while keeping tests green

Always write tests before implementation. Tests serve as executable specifications and documentation.

## Command/Query Separation (CQS)

Strictly separate operations into two categories:

- **Commands**: Perform actions, mutate state, return `void` (or `ResultAsync<void, E>`)
- **Queries**: Return data, have no side effects, are idempotent

Never mix commands and queries in the same method.

### Service Pattern

Services are interfaces (`BoardService`, `ThreadService`, `PostService`, ...) bundled as `Services`. The Hono app builds them **per request from `env`** in the `createFactory<HonoEnv>` middleware, and routes / MCP tools only read `c.get('services')`.

- **Queries**: Return `ResultAsync<T, E>` (neverthrow)
- **Commands**: Return `ResultAsync<void, E>` (neverthrow). When the caller needs a server-assigned value (e.g. the new post number), return only that value.
- Error types are classes (see the `modeling-errors-as-classes` skill)
- Domain rules (trip, numbering, cursor, validation) live as pure functions in `packages/domain`. Services do I/O and call them.

```typescript
// apps/web/src/server/app.ts (shape only)
export const createApp = (makeServices: (env: Env, ctx: ExecutionContext) => Services) =>
  createFactory<HonoEnv>({
    initApp(app) {
      app.use(async (c, next) => {
        c.set('services', makeServices(c.env, c.executionCtx));
        await next();
      });
    },
  }).createApp();

// route
const res = await c.get('services').thread.readPosts(threadID, cursor); // Query
const posted = await c.get('services').post.create(input);              // Command
```

## Open/Closed Principle (OCP)

Design modules that are:

- **Open for extension**: New behavior can be added without modifying existing code
- **Closed for modification**: Existing code remains unchanged when adding features

Achieve this through:

- Dependency injection (inject services, not instantiate them)
- Interface-based programming
- Strategy patterns where behavior varies

## Testability First

Write code with testing as a primary concern:

- Inject dependencies rather than creating them internally
- Avoid static methods and singletons that are hard to mock
- Keep functions pure where possible
- Design small, focused units with single responsibilities
- Route tests pass fake `Services` to `makeServices`, so they need no D1

### Example: Testable Service

```typescript
// ✅ Testable - dependencies injected
export const createPostService = (
  repository: PostRepository,
  bodies: BodyStore // R2 for long bodies
): PostService => ({
  create: (input) =>
    bodies.putIfLong(input.body).andThen((body) => repository.insert({ ...input, body })),
});

// ❌ Hard to test - creates own dependencies
export const createPostService = (env: Env): PostService => {
  const repository = createD1PostRepository(drizzle(env.DB)); // Cannot swap for a fake
  const bodies = createR2BodyStore(env.BODIES);               // Cannot swap for a fake
  return { ... };
};
```

Building the real implementations from `env` happens in one place: the `makeServices` passed to `createApp`. Work after the write (realtime notify, index enqueue) is started by the handler with `waitUntil`, not chained into the command's Result (see [async-error-handling.md](./async-error-handling.md)).

## No Module-Level Request State

A Worker isolate is reused across many requests, and `env` / `ExecutionContext` arrive per request. So:

- Do not hold `env`, bindings, `ExecutionContext`, the current user, or any request data in module-level variables or singletons. Build them per request and pass them in.
- State that must outlive a single call or be shared (Durable Object state, an intentional per-isolate cache) is created at the top level that owns its lifetime (the DO class, the Worker entry) and passed into factories as an argument. Never hide it in a factory closure where tests and callers can't see or replace it.
