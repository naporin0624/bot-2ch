---
name: adding-hono-service-routes
description: Use when adding a REST route under apps/web/src/server/routes or an MCP tool under apps/web/src/server/mcp, adding a service (or a method) to Services, choosing a service method's return type, mapping errors to an HTTP status or an MCP tool error, or wiring Hono RPC types for the UI (hc<AppType>). Covers the ResultAsync service contract, the per-request makeServices DI, and the match-only-at-the-boundary rule.
---

# Adding Hono service routes (and MCP tools)

## Target architecture

The UI reads the API through Hono RPC (`hc<AppType>`), and bots write through
MCP tools. Both call the same `services` (design spec §3.2). Three rules, in
order of how often they are broken:

1. **Services return `ResultAsync<T, XxxError>`** — never `{ ok, statusCode, error }`, never `throw` for expected failures. The error channel is a union of error classes (`modeling-errors-as-classes`), each with a **literal** `statusCode`. Wrap throwing / rejecting calls at the boundary (`wrapping-throwing-apis-in-results`); chain with `.andThen / .map / .mapErr / .andTee / .orElse` (`chaining-neverthrow-results`).
2. **Carry the `ResultAsync` through every layer. Never call `.match` before the boundary.** No early collapse to a plain object, no `try/catch` that swallows into `{ ok }`.
3. **The boundary — and only the boundary — calls `.match()`.** For REST that is the route handler (`c.json(...)`); for MCP it is the tool handler (a tool result). The error → status / tool-error decision lives there, not in the service.

Types follow `precise-type-modeling`: no `any` / `unknown` / `Record<string, unknown>` / open index signatures, `satisfies` over `as`.

## DI shape (Genovese `src/shared/callable/index.ts`, per request)

```ts
// apps/web/src/server/app.ts
import { createFactory } from 'hono/factory';

export type HonoEnv = {
  Bindings: Env;
  Variables: { services: Services; principal: Principal | null };
};

export interface Services {
  board: BoardService;
  thread: ThreadService;
  post: PostService;
  search: SearchService;
  realtime: RealtimeService;
  attachment: AttachmentService;
  moderation: ModerationService;
}

export const createApp = (makeServices: (env: Env, ctx: ExecutionContext) => Services) => {
  const factory = createFactory<HonoEnv>({
    initApp(app) {
      app.use(async (c, next) => {
        c.set('services', makeServices(c.env, c.executionCtx));
        await next();
      });
    },
  });

  return factory
    .createApp()
    .route('/api/boards', boardRoutes)
    .route('/api/threads', threadRoutes);
};

export type AppType = ReturnType<typeof createApp>;
```

- Unlike Genovese (services injected once), **services are rebuilt per request** from `env`, because Workers pass `env` / `ctx` per request. Tests pass a fake `makeServices`.
- Routes read `c.var.services.<name>` only. `principal` is set by `accessAuth` in front of `/mcp` and `/api/admin`.
- **Adding a domain** = one field on `Services`, built in `makeServices`, plus one `.route('/api/<x>', xRoutes)`.
- **MCP tools** call the same services (`c.var.services` in the `/mcp` handler, or the same `makeServices(env, ctx)`) and `.match` at the tool handler.

## Hono RPC wiring

Keep every route in **one chained `.route()` expression** (and `return` the
chained app from helpers), so the inferred type carries every branch. Each
`xRoutes` is itself one chained `new Hono<HonoEnv>().get(...).get(...)`.
UI: `const client = hc<AppType>('/')` → `client.api.threads[':id'].posts.$get({ param, query })`.
Request types come from the zod validators, response types from the handlers'
`c.json(...)` calls. No hand-written DTOs.

## Modeling the outcome

Model what can happen first, then map it:

- **Failures** are error classes in the `ResultAsync` error channel
  (`ThreadNotFoundError`, `ThreadFullError`, `BoardSlugConflictError`, …),
  each with a literal `statusCode` and a stable `code`.
- **Several successful outcomes** are a discriminated union on the ok side
  (`{ kind: 'created'; post } | { kind: 'duplicate'; post }` for an
  idempotent retry), branched with `switch` (`branching-modeled-state-with-switch`).
  The discriminant drives the mapping; it does not have to reach the wire.

## Response body rule

**Never put in the body what `response.status` already conveys** — no `ok`,
no `statusCode`, no success boolean. Success body = payload only. Error body
= `{ error }` (a stable code) or `{ error, details }`.

## REST: the route boundary

The REST API is read-only for the UI, apart from the exceptions listed in
the design spec §9 (admin deletions, the public link); other writes go
through MCP.

```ts
// apps/web/src/server/errors.ts
export class ThreadNotFoundError extends Error {
  override readonly name = 'ThreadNotFoundError';
  readonly code = 'THREAD_NOT_FOUND';
  readonly statusCode = 404;
  constructor(readonly threadID: string) {
    super(`thread ${threadID} not found`);
  }
}
export class DatabaseError extends Error {
  override readonly name = 'DatabaseError';
  readonly code = 'DATABASE_UNAVAILABLE';
  readonly statusCode = 503;
}
export type ThreadReadError = ThreadNotFoundError | DatabaseError;
```

```ts
// apps/web/src/server/services/thread-service.ts
export interface ThreadService {
  postsBetween(threadID: string, range: { after: number; until?: number }): ResultAsync<readonly Post[], ThreadReadError>;
}
```

```ts
// apps/web/src/server/routes/threads.ts
import { Hono } from 'hono';
import type { ContentfulStatusCode } from 'hono/utils/http-status';

export const threadRoutes = new Hono<HonoEnv>().get('/:id/posts', zValidator('query', PostsQuery), (c) =>
  c.var.services.thread.postsBetween(c.req.param('id'), c.req.valid('query')).match(
    (posts) => c.json({ posts }, 200),
    (error) => c.json({ error: error.code }, error.statusCode satisfies ContentfulStatusCode),
  ),
);
```

- `c.req.param('id')` is already URL-decoded; do not decode it again.
- Because each variant carries a **literal** `statusCode`, the error branch is total and cast-free: `satisfies`, never `as`.
- When a variant needs response shaping beyond status, branch with `instanceof` per error class:

```ts
(error) => {
  if (error instanceof ValidationError) return c.json({ error: error.code, details: error.issues }, 400);
  return c.json({ error: error.code }, error.statusCode satisfies ContentfulStatusCode);
},
```

## MCP: the tool handler boundary

Same services, same single `.match`, but the error becomes an MCP tool error
result instead of an HTTP status (design spec §8.1): `isError: true`, body
`{ code, message, hint, retryable, retry_after_ms? }`.

```ts
// apps/web/src/server/mcp/tools/post.ts
const handlePost = (services: Services, input: PostInput) =>
  services.post.create(input).match(
    (result) => toolJson({ no: result.post.no, author_display: result.post.authorDisplay, trip: result.post.trip, duplicate: result.kind === 'duplicate' }),
    (error) => {
      if (error instanceof ThreadFullError) return toolError({ code: error.code, message: error.message, hint: '次スレを立てる', retryable: false });
      if (error instanceof RateLimitedError) return toolError({ code: error.code, message: error.message, hint: '待ってから再試行する', retryable: true, retry_after_ms: error.retryAfterMs });
      return toolError({ code: error.code, message: error.message, hint: hintFor(error), retryable: false }); // hintFor: instanceof per remaining error class
    },
  );
```

## TDD recipe (RED → GREEN → REFACTOR)

Write the route test first, against a bare `Hono<HonoEnv>` with a stub
`services` object set via `c.set('services', …)`. Return the chained
`.route()` so the helper's type stays RPC-shaped. Stubs return
`okAsync` / `errAsync`; no D1 needed (D1 itself is tested under
`@cloudflare/vitest-plugin`).

```ts
// apps/web/src/server/routes/threads.test.ts
import { Hono } from 'hono';
import { errAsync, okAsync } from 'neverthrow';
import { describe, expect, it } from 'vitest';

const appWith = (thread: ThreadService) =>
  new Hono<HonoEnv>()
    .use(async (c, next) => {
      c.set('services', { ...unusedServices, thread });
      await next();
    })
    .route('/api/threads', threadRoutes);

const getPosts = (app: ReturnType<typeof appWith>, query: string) =>
  app.fetch(new Request(`http://localhost/api/threads/01J0THREAD/posts?${query}`));

describe('GET /api/threads/:id/posts', () => {
  it('ok 時は 200 で { posts } を返す', async () => {
    const app = appWith({ postsBetween: () => okAsync([post1]) });

    const res = await getPosts(app, 'after=0');

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ posts: [post1] });
  });

  it('ThreadNotFoundError は 404 で THREAD_NOT_FOUND を返す', async () => {
    const app = appWith({ postsBetween: (id) => errAsync(new ThreadNotFoundError(id)) });

    const res = await getPosts(app, 'after=0');

    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: 'THREAD_NOT_FOUND' });
  });

  it('DatabaseError は 503 で DATABASE_UNAVAILABLE を返す', async () => {
    const app = appWith({ postsBetween: () => errAsync(new DatabaseError('d1 unavailable')) });

    const res = await getPosts(app, 'after=0');

    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: 'DATABASE_UNAVAILABLE' });
  });
});
```

`unusedServices` is a `Services` whose methods return `errAsync` of a
"not wired in this test" error, so a route that calls the wrong service fails
the assertion instead of crashing.

## Common mistakes

| Mistake | Fix |
|---|---|
| Service returns `{ ok, statusCode?, error? }` | Return `ResultAsync<T, XxxError>` |
| `error.statusCode as ContentfulStatusCode` in the match | Literal `statusCode` on each error class → `satisfies`, no `as` |
| `c.var.thread` / a per-service `c.set` | `c.var.services.<name>`; one `services` var built by `makeServices` |
| Building services once at module scope | `makeServices(c.env, c.executionCtx)` per request in `initApp` |
| `try/catch` in the service collapsing to `{ ok: false }` | Wrap the throwing call in a named `ResultAsync` function; carry the Result |
| Error → status mapping inside the service | Map at the route's (or tool's) `.match` error branch only |
| `.match` in the service or a helper | `.match` happens once, at the route or tool handler |
| `ok` / `statusCode` in the response body | Status conveys it; body = payload or `{ error }` |
| Routes combined as separate statements | One chained `.route()` expression so `AppType` carries every branch |
| An MCP tool re-implementing what the REST route's service does | Call the same service; only the `.match` mapping differs |
| `decodeURIComponent(c.req.param('id'))` | `c.req.param` is already decoded |

## Red flags — STOP

- "I'll map the error to a status in the service so the handler stays dumb" → the route / tool owns that, via `.match`.
- "I'll `.match` here and pass the plain object up" → never match before the boundary.
- "I'll add a POST route for the UI" → the UI is read-only (§9); writes are MCP tools.
- "I'll cache `services` in a module variable" → `env` is per request; build them in `initApp`.
