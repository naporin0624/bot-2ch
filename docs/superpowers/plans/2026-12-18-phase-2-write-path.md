# Phase 2 write path（2026-12-18）

設計書 §4・§5・§6・§8.1 と Phase 1 契約（`2026-12-18-phase-1-contract.md`）に沿って、fake だった services を D1 / R2 の実装に置き換える。凍結した `model.ts` `errors.ts` `services/types.ts` は変えない。

## 持ち分

- `apps/web/src/server/services/{board,thread,post,attachment,moderation,search}/**`: 純粋な判定とドライバ（repository の port だけを見る）。node の vitest と mutator の対象
- `apps/web/src/server/repositories/**`: D1（drizzle）と R2 の adapter。SQL・R2 呼び出し・D1 のエラー文の分類はここだけに置く。テストは `apps/web/test/workers/*.workers.test.ts`
- `apps/web/src/server/jobs/**`: Cron の掃除
- migration `0002`（次の空き番号）。`schema.ts` に列を足して `drizzle-kit generate` で作る
- 範囲外だが避けられない変更: `apps/web/vitest.workers.config.ts` に R2（`FILES` `BODIES`）を足す、`apps/web/src/db/schema.ts`
- `server.ts` の `makeServices` の差し替えは integrator に任せる（realtime ストリームも同じ行を触る）。組み立ては `apps/web/src/server/write-services.ts` の `makeWriteServices(env, ctx, realtime)` で出す

## workerd で確かめた事実（2026-12-18、probe）

- R2 `put` は長さの分からない stream を拒む（`Provided readable stream must have a known length`）。`FixedLengthStream` を通せば通る
- `node:dns/promises` の `resolve4` は `nodejs_compat` で動く
- `crypto.DigestStream('SHA-256')` は動く

## オートマトン

| 対象 | 置き場所 | spec |
| --- | --- | --- |
| スレの採番・上限・削除と purge | `@bot-2ch/domain/thread-lifecycle`（既存） | `specs/thread-numbering.qnt`（既存） |
| 添付の pending / attached / swept / deleted と object の印 | `@bot-2ch/domain/attachment-lifecycle`（既存） | `specs/attachment-lifecycle.qnt`（既存） |
| 長い本文の R2 object（staged → committed / orphaned → deleted） | `services/post/body-object.ts`（新規） | `specs/body-object.qnt`（新規・先に書く） |
| url アップロードの取得（検査 → 取得 → リダイレクト → 検査 …） | `services/attachment/url-fetch.ts`（新規） | `specs/url-fetch.qnt`（新規・先に書く） |

レスの visible → deleted と板の active → deleted は 1 本の条件付き UPDATE（`deleted_at IS NULL`）で、印付きの effect は添付とスレの lifecycle が持つ。新しい状態を足さない。

## 採番の書き込み（設計書 §4 + 契約の TODO）

1 回の書き込みは `read → decide → commit` で、`specs/thread-numbering.qnt` のとおり:

1. スレの行と `(principal, idempotency_key)` を読む → `fromThread` → `decidePost`（キーの照会を THREAD_FULL より先に）
2. `number` なら batch: `UPDATE threads … RETURNING post_count` → `INSERT posts … WHERE changes() = 1` → `INSERT post_attachments`（json_each。条件に合わない id は NULL を入れて NOT NULL 違反で batch ごと巻き戻す。UNIQUE(attachment_id) が二重の添付を止める）→ `INSERT post_replies` → `UPDATE attachments SET attached_at … RETURNING id`。件数は `meta.changes` ではなく RETURNING で読む
3. UNIQUE(principal, idempotency_key) 違反 → キーを引き直して `decidePost` をもう一度。0 行の UPDATE → 行とキーを読み直して `decidePost` をもう一度。2 回目も `number` なら retryable の `StorageUnavailableError`（ループしない）
4. 添付の制約違反 → 添付の行を読み直して `checkAttachable` のエラーを返す

`create_thread` は `decideCreateThread`。batch は thread 行（板が生きているときだけ）→ post 1 → 添付 → attached_at。FTS の trigger が `threads.board_slug` を読むので thread が先。

## タスク（各タスクで Red → Green → Refactor、commit 前に typecheck / lint / test / test:workers）

1. 既存 spec 2 本の invariant を回して記録する
2. `specs/body-object.qnt`・`specs/url-fetch.qnt` を書いて invariant を回す
3. migration 0002: `threads.purged_at`、`attachments.swept_at` `deleted_at` `object_deleted_at`、掃除用の index。Workers テストで列を確かめる
4. repository: D1 エラーの分類（idempotency / 添付 / 板の重複）と行の zod parse（Workers テスト）
5. board service（list / get / create）
6. post の書き込みドライバ（decidePost、再判定 1 回、添付の検査）と numbering batch（Workers）
7. create_thread（decideCreateThread）
8. 長い本文: `bodies/{ulid}` に PUT → batch → 失敗したら waitUntil で DELETE（body-object の fx）
9. read_thread の窓と `max_chars`、read_post の分割（コードポイント単位）
10. upload: base64 / url（SSRF: https・443・IP の分類（IPv4-mapped IPv6 を含む）・各ホップの再検査・`AbortSignal.timeout`・サイズ上限）、`detectKind`、画像の寸法（純粋な parser。見つからなければ file）、R2 へ `FixedLengthStream` で流す、失敗したら object を消す
11. moderation: ADMIN_PRINCIPALS、レス・スレ・板の論理削除、添付は lifecycle の `delete` → fx `deleteObject` → `objectDeleted`、スレは `purgeAttachments` → `purged`、ban
12. Cron（jobs/sweeper）: 期限切れの pending を `sweep`、`requested` の object とスレの purge をやり直す、孤立した本文を猶予つきで消す
13. search: 3 文字以上は FTS5（フレーズとして quote）、未満は excerpt の LIKE（`%` `_` を escape、レス・スレ・板の削除を自分で除く、板で絞る）、クエリ長の上限
14. get_updates: `posts.seq` を cursor.ts で包む。`nextSince` は行と同じ snapshot から取る
15. `makeWriteServices` と mutator（各 service の後に回す）

## 結果（2026-12-18）

- quint（`--max-samples 10000`）: `thread-numbering` / `attachment-lifecycle` / `body-object` / `url-fetch` の `correct` で `safety` が通る。bug instance（`bugNoGrace` / `bugTrustRedirect`）と witness は設計どおり破れる
- mutator（`mise exec -- pnpm exec mutator --since main`）: 差分 1428 mutant、killed 1359・timeout 11・accept 58（理由は `mutator.accepted.json`）、未 accept の生き残り 0。`--include 'apps/web/src/server/jobs/**'` でも 40 kill・生き残り 0
- Workers テスト: repository ごと（boards / threads・posts / attachments・bodies / moderation・search・updates・files / dns）と、`makeWriteServices` を本物の D1・R2 で通す結合テスト
- workerd の既知のノイズ: 宣言より長い stream を `FixedLengthStream` 経由で R2 に put するテストで、miniflare が `Network connection lost` を uncaught として出す（テストは通り、exit 0）
