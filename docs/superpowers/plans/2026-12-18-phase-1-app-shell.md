# Phase 1 APP-SHELL ストリーム 実装プラン（2026-12-18）

設計書 §3・§4・§8・§12（Phase 1 app shell）と契約（`2026-12-18-phase-1-contract.md`）に沿って、`apps/web` の外枠を作る。ブランチは `phase-1-app`（`phase-1` から切る）。

## 守ること

- 凍結した `apps/web/src/server/services/types.ts`、`packages/domain/**`、`specs/**`、`package.json`、`pnpm-lock.yaml`、root の `mutator.config.json` は変えない。`HonoEnv` / `MakeServices` は `types.ts` から import する
- package.json の scripts も変えない。drizzle-kit と Workers テストは下に書いたコマンドで直接回す
- TDD（Red → Green → Refactor）。純粋関数は表テストにする。mutator は `--include` で対象を指定して回す
- デプロイ固有の値（ドメイン、AUD、ID、メール）はコードにもテストにも入れない。テストでは `example.cloudflareaccess.com` などの例示用の値を使う

## 状態機械と quint について

このストリームのコードは、イベントをまたいで状態を持たない。

- アクセス判定はリクエストごとの純粋な決定（`decideAccess(config, token)`）なので、オートマトンではなく決定関数として表テストにする
- 採番（`thread-numbering.qnt`）と Room DO（`realtime-catchup.qnt`）の spec は DOMAIN / realtime ストリームの持ち分（`specs/**`）。ここでは D1 batch の性質を Workers テストで確かめる spike だけを行い、spec の不変条件（隙間なし・重複なし・1000 以下・冪等）を実 D1 で測る

そのため、このストリームでは `.qnt` を書かない。

## ファイル配置

| ファイル | 中身 | テスト |
| --- | --- | --- |
| `src/server/routing.ts` | `routeOf(pathname)` → `'hono' \| 'start'`（`/api` `/mcp` `/ws` `/files`） | 表 |
| `src/server.ts` | Worker のエントリ。`fetch`（routing → API app / ページ app）、`scheduled`、`RoomDO` の export | dry-run で確認 |
| `src/server/app.ts` | `createApp(makeServices, deps?)`（Genovese 形の DI）と `createPagesApp(render, deps?)`（Start の前にも accessAuth を置く） | app.request |
| `src/server/middleware/access-decision.ts` | `normalizeTeamDomain` / `decideAccess` / `principalFromClaims`（純粋） | 表 |
| `src/server/middleware/access-auth.ts` | jose の検証を `ResultAsync` で包み、判定結果で `principal` を set。検証器は注入できる | 実鍵で署名した JWT |
| `src/server/middleware/mask-author.ts` | `maskAuthor` / `summarizeMcpRequest`（純粋） | 表 |
| `src/server/middleware/request-log.ts` | author の秘密を伏せたリクエストログ | 出力を捕まえる |
| `src/server/limits.ts` | env から上限を読む。`/mcp` の bodyLimit の値 | 表 |
| `src/server/http-error.ts` | ドメインエラー → REST の JSON（`{error}` / `{error, details}`、`Retry-After`） | 表 |
| `src/server/schemas.ts` | wire の zod schema（brand 付き）。DOMAIN の schema ができたら差し替える | 表 |
| `src/server/routes/*.ts` | REST（読み取りのみ）、`/ws`、`/files` | fake services |
| `src/server/files/headers.ts` | `/files/:id` の応答ヘッダー（純粋） | 表 |
| `src/server/mcp/*.ts` | `createMcpHandler` で 15 ツールを登録。エラー → `{code,message,hint,retryable,retry_after_ms?}` | JSON-RPC を直接投げる |
| `src/server/services/unimplemented.ts` | Phase 2 までの本番用 `makeServices`（全 method が `StorageUnavailableError`） | 表 |
| `src/server/services/fake.fixture.ts` | テスト用 fake（mutator の対象外の名前） | — |
| `src/server/scheduled.ts` | Cron: `attachment.sweepExpired(now)` | fake |
| `src/db/schema.ts`、`drizzle.config.ts`、`src/db/migrations/` | §4 のスキーマ、初期 migration、FTS5 の custom migration | Workers テスト |
| `test/workers/*.workers.test.ts`、`vitest.workers.config.ts` | spike（D1 の採番 batch、RoomDO） | workerd |

Workers テストは `src/**/*.test.ts`（web の node 設定）にも `apps/web/src/server/**/*.test.ts`（mutator の設定）にも当たらない場所に置く。

## タスク

### 1. routing とエントリ

1. Red: `routeOf` の表（`/api` `/api/x` `/mcp` `/ws/threads/1` `/files/x` → hono、`/` `/apix` `/mcpx` `/board/1` → start）
2. Green: `routing.ts`
3. `server.ts`: `fetch` は `routeOf` で API app かページ app に振り分ける。`scheduled` は `runScheduled`。`RoomDO` を export
4. `scheduled.ts`: Red（sweep が呼ばれる / 失敗は console.error で記録して resolve）→ Green

### 2. createApp の DI

1. `fake.fixture.ts`: `fakeServices(overrides)`。既定は `unimplementedServices`
2. Red: リクエストごとに `makeServices(env, ctx)` が呼ばれる（2 回叩くと 2 回）、ルートは `c.var.services` を見る
3. Green: `createFactory<HonoEnv>({ initApp })` で `c.set('services', makeServices(c.env, c.executionCtx))`

### 3. accessAuth・bodyLimit・ログ

1. `decideAccess` の表: `ENVIRONMENT` がちょうど `development` のときだけ bypass（固定 principal `dev@localhost`）。それ以外で `ACCESS_TEAM_DOMAIN` か `ACCESS_AUD` が空なら deny（misconfigured）。token が無ければ deny（missing-token）。あれば verify（issuer = 正規化したチームドメイン、certs = `<issuer>/cdn-cgi/access/certs`）
2. `principalFromClaims` の表: user token は `email`、service token は `common_name`（`sub` は空文字）。どちらも無ければ deny
3. middleware: 実鍵（jose の `generateKeyPair`）で署名した JWT で、正しい token / 期限切れ / aud 違い / iss 違い / 署名違い / bypass を確かめる。deny は 401 `{error:'UNAUTHORIZED'}`
4. `limits.ts`: `MAX_BODY_BYTES` などを正の整数として読み、壊れた値は既定値にする。`/mcp` の上限 = 本文の上限 + base64 添付の上限 × 4/3 + 64 KiB。同じ値を `createMcpHandler` の `maxRequestBodySize` に渡す
5. `maskAuthor`: `名前#秘密` → `名前#***`。`summarizeMcpRequest` は JSON-RPC の method・tool 名・伏せた author だけを返す
6. request-log: 秘密がログに出ないことを確かめる

### 4. REST と MCP

REST（UI 用、読み取りのみ）:

| ルート | service |
| --- | --- |
| `GET /api/boards?cursor` | `board.list` |
| `GET /api/boards/:slug` | `board.get` |
| `GET /api/boards/:slug/threads?sort&cursor` | `thread.list` |
| `GET /api/threads/:id` | `thread.get` |
| `GET /api/threads/:id/posts?after&until \| before \| around \| tail&max_chars&limit` | `thread.read` |
| `GET /api/threads/:id/posts/:no` | `post.get` |
| `GET /api/threads/:id/posts/:no/chunk?offset&length` | `post.readChunk` |
| `GET /api/search?q&board&mode` | `search.search` |
| `GET /api/updates?since&board` | `thread.updates` |
| `GET /ws/threads/:id`、`GET /ws/boards/:slug` | `realtime.connect` |
| `GET /files/:id` | `attachment.open`（§5 のヘッダー） |

MCP（`createMcpHandler`、ステートレス、素の Hono の `/mcp` に置く。`createMcpHonoApp` は使わない）: §8.1 の 11 個と管理用の 4 個。

1. Red → Green: まず `list_boards` を `app.request('/mcp')` まで通す（応答は JSON と SSE の両方を読めるヘルパーで読む）
2. `tools/list` が 15 個ちょうどで、読み取り系に `readOnlyHint: true` が付いていることを確かめる
3. 各ツール: 引数 → service の入力の写像、成功の wire 形（snake_case）、ドメインエラー → `isError` の本文
4. `hintFor(error)`: `code` で網羅する switch。表テスト（18 code）
5. 入力の検証失敗も `VALIDATION_FAILED` と違反したフィールド名で返す

### 5. drizzle スキーマと migration

- `drizzle.config.ts`（`dialect: 'sqlite'`、schema → `src/db/schema.ts`、out → `src/db/migrations`）
- 生成: `cd apps/web && mise exec -- pnpm exec drizzle-kit generate --name init`
- FTS5: `mise exec -- pnpm exec drizzle-kit generate --custom --name posts_fts` に trigram の仮想テーブルと trigger を書く
- 設計書 §4 に無いもの: BAN の保存先（`banned_principals`）、`get_updates` 用の `posts.seq`。integrator に報告する

### 6. spike

- (a) `@cloudflare/vitest-plugin` を vitest 5.1.2 で動かす。D1: 成功 → 上限で失敗（`changes()` が前の文の値を引きずらないこと）、冪等キーの衝突で `post_count` の更新が巻き戻ること（エラーの文面も記録）、995 から 10 並列で 5 件だけ成功して番号が連続すること。RoomDO: stub を取って RPC が届くこと
  - 実行: `cd apps/web && mise exec -- pnpm exec vitest run --config vitest.workers.config.ts`
- (b) `pnpm build` のあと `wrangler deploy --dry-run` で、`scheduled` と `RoomDO` が出力に残っていることを確かめる

## spike の結果

### (a) `@cloudflare/vitest-plugin` 1.13.0 + vitest 5.1.2

- 動いた。設定は `apps/web/vitest.workers.config.ts`（`cloudflareTest({ main, miniflare })`）。`main` は `test/workers/entry.ts`（`RoomDO` だけを export する test Worker）にして、TanStack Start の virtual module を読み込ませない
- 実行: `cd apps/web && mise exec -- pnpm exec vitest run --config vitest.workers.config.ts`（18 件すべて通過）。`pnpm test` には入れていない（root の projects は `apps/*/vitest.config.ts` だけを見る）
- **RoomDO**: workers-sdk#16850（DO の on-demand import の失敗）は再現しなかった。`runInDurableObject` で stub の中に入り、storage を読み書きできた。SQLite の DO にするには miniflare 側でも `durableObjects: { ROOM: { className: 'RoomDO', useSQLite: true } }` が要る（wrangler.jsonc の `new_sqlite_classes` は読まれない）
- **採番 batch**（設計書 §4 の SQL そのまま）:
  - 隙間なく 1, 2, 3 と採番する。1000 で止まる（999 から 2 回書くと 1000 だけが入る）
  - full / archived / deleted のスレには、直前に別スレへの batch が成功していても何も入らない（`changes()` は同じ batch の文 1 を見ていて、前の batch の値を引きずらない）
  - `(principal, idempotency_key)` が衝突すると batch 全体が巻き戻り、`post_count` も戻る。エラー文は `UNIQUE constraint failed: posts.principal, posts.idempotency_key`（`isIdempotencyKeyViolation` はこの文面で判定できる）。別の principal なら同じ key を使える。key なし（NULL）は何件でも入る
  - 1000 番目を書いた冪等キーで再送すると、bump は 0 行で UNIQUE 違反にならない。write path は `THREAD_FULL` を返す前に `(principal, idempotency_key)` を引き、あれば `duplicate` として返すこと
  - 995 から 10 本を `Promise.all` で同時に書くと、ちょうど 5 本が成功し、番号は 996〜1000 で連続する
  - `posts.seq = (SELECT COALESCE(MAX(seq), 0) + 1 FROM posts)` を同じ INSERT で振ると、スレをまたいで単調に増える
- **注意（write path 向け）**: D1 の `meta.changes` は trigger の書き込み（FTS への INSERT）も数える。1 レスの INSERT で 4 になった。INSERT が入ったかは `RETURNING no` の行数で判定する
- **FTS5 trigram**: 3 文字（`雑談ス`）で当たり、2 文字（`雑談`）は 0 件（LIKE に落とす）。論理削除と物理削除で索引から消える。物理削除の trigger が無いと rowid が再利用されて FTS 側で衝突したので、`posts_fts_after_delete` を足した

### (b) `wrangler deploy --dry-run`

- `pnpm build` のあと `CI=1 pnpm exec wrangler deploy --dry-run` が通った。出力の `dist/server/index.js` は `export { RoomDO, worker_entry_default as default }` で、default に `fetch` と `scheduled` がある
- bindings: ROOM（DO）、DB（D1）、FILES / BODIES（R2）、RATE_LIMITER と vars がすべて出た。cron（`17 * * * *`）を `wrangler.jsonc` の `triggers` に足し、`dist/server/wrangler.json` に入ることを確かめた

## mutator

- 実行: `mise exec -- pnpm exec mutator --since phase-1 --include 'apps/web/src/server/**' --exclude '**/*.fixture.ts' --exclude '**/*.test.ts' --threshold-break 100`（config の `include` は services だけなので、server 全体は CLI で広げる）
- 結果: 1094 mutant 中 Killed 1046、RuntimeError 17、accepted 16（ignored 31 にはこれを含む）、生き残り 0。score 100%。config の include（services だけ）で回すと 38 mutant で 100%
- `mutator.accepted.json` に理由付きで 16 件: Hono の route path `''` と `'/'`（4）、`legacy` の `'stateless'` と `''`（SDK は `'reject'` 以外を stateless として扱う）、`readByteLimit` の `?? ''`、`parseJSON` の空 catch、never-default（9。値は services / `decideAccess` が作る内部の union で、公開入力から届かない）
- tool の title / description / annotations / input schema は `src/server/mcp/__snapshots__/tools-list.json` に固定した。bot 向けの契約なので、差分は API の変更としてレビューする

## integrator への報告

- 設計書 §4 に無いものを足した: `posts.seq`（get_updates のカーソル）、`banned_principals`（ban_principal）、`deleted_reason` 列
- 契約で足りないもの: moderation の method が `void` を返すので、`delete_thread` / `delete_board` の後に板の部屋へ合図を送れない（板の slug が分からない）。`post` の後の `threadBumped` も `Thread` が返らないので送れない。今は `posted` / `threadCreated` / `postDeleted` だけを送る
- board の slug から `api` `mcp` `ws` `files` `search` `assets` を除いた（`/$board` とサイトのパスが衝突するため）
- `boards` に `create_board` の `idempotency_key` を置く列が無い（同じ slug は `BoardExistsError` で済むので足していない）
- wire の zod schema（`src/server/schemas.ts`）は DOMAIN の schema ができたら差し替える。slug の規則（`^[a-z0-9-]{2,32}$`）は仮
- base64 アップロードの上限 `BASE64_UPLOAD_MAX_BYTES`（8 MiB）を `src/server/limits.ts` に置いた。DOMAIN の limits と揃える
