# Phase 3b ROUTE ストリーム（2026-12-18）

持ち分: `apps/web/src/server.ts`、`apps/web/src/server/app.ts`（と `app.fixture.ts` / `app.test.ts`）、`apps/web/src/server/routing.ts`（削除）、`apps/web/src/server/middleware/access-auth.ts`。

状態について: どちらのタスクも状態を持たない（リクエストごとの純粋な振り分けと判定）。`decideAccess` は既にコメントで「Stateless: no automaton, a pure decision」としている。順序も無いので quint の spec は足さない。TDD は表テストで行う。

## Task 1: TanStack Start のページを Hono アプリに `route` で載せる

今: `server.ts` が `routeOf(pathname)` で `app.fetch` と `pages.fetch`（`createPagesApp`、requestLog と accessAuth をもう一度掛ける）を振り分ける。

後: Hono アプリ 1 本。

```
createApp(makeServices, deps)
  .use(requestLog) .use(accessAuth)          ← 1 回だけ
  .route('/', apiRoutes)                     ← /api/* /ws/* /files/* /mcp/*（AppType はここから）
  .all('/api/*' | '/mcp/*' | '/ws/*' | '/files/*', JSON 404)   ← SSR に落とさない
  .route('/', pagesApp(deps.renderPage, dispatch = app.fetch)) ← all('*') で handler.fetch
```

- `AppDeps.renderPage: (request, dispatchAPI) => Response`。`server.ts` は `handler.fetch(request, { context: { apiFetch: createInProcessApiFetch(request, dispatchAPI) } })` を渡す
- `dispatchAPI` は同じアプリの `app.fetch(request, env, ctx)`（SSR loader が in-process で API を呼ぶ）
- `AppType` は API ルートだけの型にする（pages の `*` を `hono/client` の型に混ぜない）
- `server.ts` の default export は `{ fetch: app.fetch, scheduled }`

1. Red: `app.test.ts` に経路表テストを足す（path → API の JSON 404 / SSR）。`/api` `/api/` `/api/nope` `/mcp/x` `/ws` `/ws/nope` `/files` `/files/a/b` は JSON 404 で render は呼ばれない。`/` `/apix` `/mcpx` `/wsx/threads` `/filesystem` `/news/01J0` `/search` `/board/api` は render。
2. Red: page の render が in-process の dispatch で `/api/boards/news` を呼べる。Access 無しでは render しない。requestLog は page 1 件につき 1 行。
3. Green: `createApp` を書き換え、`createPagesApp` / `routing.ts` / `routing.test.ts` を消す。
4. `pnpm smoke` で実機（vite preview）でも確かめる。

## Task 2: Access の secret が無いときの 500

今: secret 未設定だと `env.ACCESS_AUD` / `env.ACCESS_TEAM_DOMAIN` は `undefined`。`decideAccess` の `.trim()` が throw して 500 になる。

1. Red: `access-auth.test.ts` に表テスト（AUD / TEAM_DOMAIN / 両方が `undefined`）。401 と misconfigured のログ 1 回を期待する。development は今まで通り bypass。
2. Green: 境界（`resolvePrincipal` で env を読む所）で `?? ''` にして `decideAccess` の misconfigured の経路に通す。fail closed のまま。

## 確認

`pnpm lint && pnpm typecheck && pnpm test && pnpm test:workers`（`apps/web`）、`pnpm smoke`。mutator は対象（`packages/domain` / `server/services`）に差分が無ければ変更ファイルに対して回して結果を記録する。
