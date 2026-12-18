# Phase 3b: lint を 0 警告にして warning で落とす

branch: `phase-3b-lint`

## ゴール

- `pnpm exec oxlint --type-aware .` の警告を 0 にする（disable コメント・設定変更は使わない）
- root の `lint` と lint-staged の oxlint に `--deny-warnings` を付ける
- `thread-stream` の re-read が無限に再試行される問題を直す（404 で drop、一時的な失敗は上限で drop）

## 1. reread（spec → Red → Green）

> 統合（`2026-12-18-phase-3b-integrate.md`）で変えた点: 一時的な失敗の上限（`MAX_REREAD_RETRIES`）はやめ、30 秒で頭打ちの backoff で再試行を続ける（上限で諦めると、障害のあとも削除が reload まで表示に残るため）。`rereadGone` は `reread` と同じ遷移だったので `reread` に畳み、404 を「答えが出た」とみなすのは hook（`goneOn404`）だけにした。spec は `rereadBugNoCap` / `boundedRetries` / `neverGaveUpAtCap` を外し、`rereadBugGiveUpAtCap` と witness `neverRetriedPastCap` を足した。

1. `specs/stream-lifecycle.qnt` の `reread` module
   - 環境の `gone`（GET が 404 を返す post）と entry ごとの `retries` を足す
   - 404 の応答は entry を drop、一時的な失敗は `retries >= MAX_REREAD_RETRIES` で drop
   - 不変条件: `boundedRetries`、`noEntryAfterGone`、`heardIsShownWhenSettled`（ghost `droppedGone` / `droppedCap` で「諦めた」を許す）
   - bug instance: `rereadBugRetryGone`（404 を失敗と同じに扱う）、`rereadBugNoCap`（上限なし）。既存の `rereadBugForgetOnFail` は残す
   - witness: `neverGaveUpOnGone`、`neverGaveUpAtCap`
2. `packages/domain/src/thread-stream.test.ts` に表テストを足す（Red を確認）
   - `rereadGone`: inflight → drop、requested / waiting → 同じ state、terminated → 同じ state
   - `rereadFailed`: `retries < MAX` → waiting、`retries === MAX` → drop（境界の両側）
3. `thread-stream.ts`: `MAX_REREAD_RETRIES`、`rereadGone` event（`onRereadEvent`・`onLive`・`onTerminated` に足す）
4. driver: `deps.reread` は `'updated' | 'gone'` を返し、`gone` は `rereadGone` を dispatch
5. `use-thread-stream.ts`: `ApiError` の 404 を `gone` にする（abort・5xx・network は失敗のまま）

## 2. lint の警告（振る舞いを変えないリファクタ）

| file | 直し方 |
| --- | --- |
| `thread-cache.test.ts` | 使っていない import を消す |
| `repositories/moderation.ts` | 各メソッドを module の関数に分ける |
| `features/markdown/read-more.ts` | `transition` の case を helper に分ける |
| `features/thread/follow.ts` | older ボタンの event を `onOlderEvent` に分ける |
| `test/workers/seed.ts` | 画像列と時刻列の組み立てを helper に分ける |
| `realtime/stream-driver.ts` | `connect` / `request` / `run` を module の関数にする |
| `mcp/tool-result.ts` | `hintFor` を 3 段の switch にする（前段の `default` が残りを次の段へ） |
| `ui/dialog` | `div role="dialog"` を react-aria-components の `Dialog` にする |
| `ui/splash` | `<output>` にし、中身を phrasing content（span）にする |
| `realtime-port.test.ts` | `.tsx` にして providers を JSX で組む（mutator の include に足す） |
| `scripts/smoke/smoke.ts` | check を段ごとの関数に分ける |

## 3. 仕上げ

- `--deny-warnings` を `lint` と lint-staged に足す
- `pnpm lint && pnpm typecheck && pnpm test`、`pnpm test:workers`、`pnpm -F @bot-2ch/ui test:browser`
- mutator（`--since main`、`--scope scope` でも）で差分の mutant を 0 にする
