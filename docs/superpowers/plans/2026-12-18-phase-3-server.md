# Phase 3 SERVER ストリーム（2026-12-18）

`phase-3` から切った `phase-3-server` で進める。持ち分は `apps/web/src/server/**`（hardening ストリームが足す `mcp/tools/moderation.ts` の notify 1 行を除く）と `packages/domain/src/schemas*`。課題の都合で `packages/domain/src/room.ts` / `markdown-policy.ts`、`specs/*.qnt`、`apps/web/src/realtime/room.ts` も最小限だけ触る（integrator に申告する）。凍結ファイル（`model.ts` / `errors.ts` / `services/types.ts`）は変えない。

各タスクは Red → Green → Refactor。commit の前に `pnpm typecheck && pnpm lint && pnpm test && pnpm spec:typecheck`、D1 / DO / R2 に触れたら `pnpm test:workers`。mutator は `mise exec -- pnpm exec mutator --since phase-3` で回し、生き残りを 0 にする。

## 順番

1 → 6 → 4 → 5 → 3 → 2（小さく独立したものから。2 が最大）。

## Task 1: wire schema を domain に一本化

- Red: `packages/domain/src/schemas.test.ts` に、server 側にしか無かった性質を移す。予約 slug（`api` `mcp` `ws` `files` `search` `assets`）、`threadSortSchema` / `searchModeSchema`、`queryPostNoSchema` / `queryCountSchema` / `queryOffsetSchema`、`toValidationError`（`(root)`）、`searchQuerySchema` と `MAX_QUERY_CHARS = 200`
- Red: `markdown-policy.test.ts` に `LINK_SCHEMES`（`http` `https` `mailto`）と `replyRefPattern()`（呼ぶたびに新しい `/g` regex）
- Green: domain に実装。値の食い違いは次のとおり決める（wire の変更として報告する）
  - ULID は domain の `[0-7]` 始まり、冪等キーは printable ASCII 1〜128（domain の決定）
  - cursor は 512、principal は 320（server 側。実運用の MCP / REST が使っていた値）
- Refactor: `apps/web/src/server/schemas.ts` と test を消し、import を `@bot-2ch/domain/schemas` に差し替える。`routes/search.ts` の `MAX_QUERY_CHARS` / `searchQuerySchema` も消す。`tools-list.json` の差分を目で確かめてから更新する
- UI 側（`features/**`、`routes/search.tsx`）の 3 つの写しは integrator に一覧で渡す

## Task 6: 冪等キーの再送と初回の競合（Workers）

- `test/workers/idempotency-race.workers.test.ts`。両方の呼び出しを開始してから await する
  - 同じキーの `post` 2 本 → `created` と `duplicate`、同じ番号、行は 1 つ、`post_count` は 1 回だけ増える
  - 同じキーの `create_thread` 2 本 → `created` と `duplicate`、同じスレ ID、スレ行は 1 つ
  - 同じキーの `post` と `create_thread` → 片方だけが書け、他方は `ValidationError`（`idempotency_key`）。スレ行やレスの漏れが無い
- 再判定（`keyTaken` → 読み直し）を外すと落ちることを一度確かめる

## Task 4: Room DO が ping 以外の client frame を 1008 で閉じる

- spec: `specs/room.qnt` の `Message` に `frame: Ping | Other` を持たせ、`Other` は `Closing(code 1008)`、`Ping` は `Idle` のまま。不変条件（`seenWithinCommitted` ほか）が通ることを quint run で確かめる
- Red: `room.test.ts` の表で message 行を ping / other に分ける。fx は `closeSocket 1008 'unexpected frame'`
- Green: `RoomEvent` の `message` に `frame: 'ping' | 'other'`。DO は受けた data を `'ping'` かどうかで分類して渡す
- Workers: `room.workers.test.ts` の「無視する」テストを「1008 で閉じ、他のソケットには何も流れない、lastNo は保存されない」に書き換え、ping は pong のまま

## Task 5: 拒否理由の細分化

- `AttachmentDenialReason` は凍結の `model.ts` にあるので `dns-failed` は足さない（integrator に diff を渡す）
- 自分の範囲: url-fetch の自動機械で「名前が引けない」を `unsafe` と分ける（`checked` を `safe | unsafe | unresolved`、`FetchFailure` に `unresolved`）。spec（`url-fetch.qnt`）を先に直す
- wire の理由は今のまま `unsafe-url` に写す（`dns-failed` を足すときに 1 行変える）

## Task 3: 検索の IP 単位のレート制限

- `SearchInput` / `HonoEnv` は凍結なので、route 層で `SEARCH_RATE_LIMITER` と `cf-connecting-ip` を読む
- Red: `routes/search.test.ts` に、上限を超えたら 429 `RATE_LIMITED` + `retry-after`、binding が無い・throw するときは通す（log）、キーは `search:ip:<ip>`、IP の無い in-process 呼び出し（SSR）は制限しない
- Green: `createSearchRoutes` 相当ではなく、`c.env` から limiter を作る小さな middleware（`middleware/search-limit.ts`）
- MCP の `search` は対象外（principal 単位で別に考える）。SSR の転送ヘッダは integrator に頼む

## Task 2: FILES の孤児掃除

- spec: `specs/file-object.qnt`（PUT → INSERT の間に Cron が読んでも、猶予が PUT〜INSERT の上限より長ければ行のある object を消さない）と `specs/prefix-walk.qnt`（mark は列挙したキーにだけ進む、末尾で戻る、1 回の run のページ数は上限つき、どのキーも有限回の run で訪れる）
- 自動機械
  - `services/attachment/file-object.ts`: `staged | owned | orphaned{object}`、`fromListing(uploadedAt, owned, now)`、fx `deleteObject`
  - `services/sweep/prefix-walk.ts`: `reading | listing{startAfter, page, failures} | settling{…} | marking{lastKey, failures} | finished{failures}`。カウンタと cursor は状態に持つ。ドライバ `runPrefixWalk(ports)` は transition / fx を回すだけ
- ports: `FileStore` に `list` / `owned` / `readMark` / `writeMark`（`sweep_marks` の `files`）。`createFileStore(bucket, db)`
- `jobs/sweeper.ts` に「orphaned files」の段を足す
- Workers: adapter（R2 list と D1 の行の有無、mark の往復）を本物で確かめる
