# Phase 2 REALTIME ストリーム 実装プラン（2026-12-18）

> **For agentic workers:** REQUIRED SUB-SKILL: superpowers:executing-plans（インラインで実行する）。シグネチャは実装後に合わせ直す。正本はコード。

**Goal:** 設計書 §2.3 の「合図（Push）+ 差分 Pull」を動かす。Room DO（Hibernation API）、`RealtimeService`（`notify` / `connect`）、ブラウザ側の `useThreadStream` / `useBoardStream`。

**Architecture:** 状態はすべてオートマトン（`.claude/rules/state-machines.md`）。Phase 1 の `packages/domain/src/room.ts`（スレの部屋）と `thread-stream.ts`（クライアントの追いつき）をそのまま使い、ドライバだけを書く。新しいオートマトンは板の部屋のまとめ送り（alarm）1 つだけで、Quint を先に書く。

**Branch:** `phase-2-realtime`（`phase-2` から）。凍結ファイル（`model.ts` / `errors.ts` / `services/types.ts`）と `packages/domain/**`、`server.ts`、vitest / mutator の設定は変えない。

**持ち分:** `specs/room.qnt`（新規）、`apps/web/src/realtime/**`、`apps/web/src/server/services/realtime/**`。

---

## 0. 決めたこと

### 0.1 置き場所と mutator

mutator の `include` は `packages/domain/src/**` と `apps/web/src/server/services/**`、テストは node の `*.test.ts` だけ。だから **新しい純粋なコードは全部 `services/realtime/` に置く**（DO もそこから import する）。`src/realtime/` は薄いドライバ（DO クラス、ブラウザのドライバ、hook）だけにし、mutator の対象外であることを報告に書く。

### 0.2 spike の結果（workers-sdk#16850）

vitest 5.1.2 + `@cloudflare/vitest-plugin` 1.13 の workerd で次が動いた（Phase 1 の回避策なしで足りる）:

- `import { retryable } from 'cloudflare:durable-objects'`、`env.ROOM.getByName(name, { retry })`
- `stub.fetch` の 101 upgrade + `ctx.acceptWebSocket(ws, tags)` + `setWebSocketAutoResponse`（ping → pong）
- `runDurableObjectAlarm(stub)`、DO から `@bot-2ch/domain/room` の import

hibernation を強制する API は無いので、「組み立て直し」は storage に値を置いてから接続・通知し、DO がフィールドを持たないこと（state を毎回 storage と `getWebSockets()` から作ること）で確かめる。

### 0.3 部屋の種類と合図の振り分け（`services/realtime/route-signal.ts`）

| `RealtimeSignal` | 部屋 | DO の RPC 引数（`RoomCall`） |
| --- | --- | --- |
| `posted{threadID, lastNo}` | `thread:{threadID}` | `{ kind: 'posted', lastNo }` |
| `threadCreated{thread}` / `threadBumped{thread}` | `board:{thread.board}` | `{ kind: 'board', change: { kind: 'upsert', thread } }` |
| `threadDeleted{board, threadID}` | `board:{board}` | `{ kind: 'board', change: { kind: 'deleted', threadID } }` |
| `postDeleted{threadID, no}` | なし | — （`room.ts` の `RoomSignal` に削除の合図が無い。契約変更の要望として報告） |

- `posted` は板の slug を持たないので板の部屋には届かない。書き込み側が `posted` と `threadBumped` の 2 つを送る（統合メモ）。
- DO の RPC は `notify(call: RoomCall)` の 1 本。`retryable()` を付ける。

### 0.4 RoomDO（`src/realtime/room.ts`）

DO は 1 クラスで 2 つのオートマトンを動かす。

1. **スレの部屋 = `@bot-2ch/domain/room`**（ソケットの一生と `posted`）。板の部屋も accept / closed / errored はこれで扱う（板は `lastNo` を持たないので hello は出ない）。
2. **板のまとめ送り = `services/realtime/board-batch.ts`**（新規、Quint 先行）。`notify(board)` で保留に足し、alarm が無ければ ~1 秒後に張る。alarm で保留をまとめて broadcast して消す。保留と alarm の有無は storage から毎回組み立てる。

ドライバの約束（Phase 1 の「組み立て直し型」）: 組み立てる → `transition` を 1 回 → 参照が変わったときだけ `fx` を順に実行 → 捨てる。

- 接続上限: `services/realtime/admission.ts` の純粋な判定。DO 全体の数（`getWebSockets()`）と IP ごとの数（`getWebSockets('ip:<addr>')`）。超えたら 429 + `Retry-After`。IP ごとの上限は **部屋ごと** になる（報告に書く）。
- クライアント → DO のフレームは ping（auto-response）以外すべて `message` イベント = 無視。

### 0.5 RealtimeService（`services/realtime/index.ts`）

`makeRealtimeService({ room: DurableObjectNamespace<RoomDO>, waitUntil })`。

- stub は `room.getByName(name, { retry: { maxRetries: 4, timeoutMs: 5000 } })`（`services/realtime/stub.ts`）。自前のリトライは書かない。
- `notify(signal)`: 振り分けた部屋ごとの RPC を `waitUntil` に渡し、最後まで失敗したら `console.error`。すぐに `ok` を返す（呼ぶ側は待たない）。
- `connect(room, request)`: Origin を検証（`request.url` 自身の origin と一致。固有値は持たない）→ upgrade でなければ 426 → DO の `fetch` に渡す。DO の 429 は `RateLimitedError`、届かなければ `RealtimeUnavailableError`。

### 0.6 クライアント

- `src/realtime/stream-driver.ts`: フレームワークに依らない常駐ドライバ `createStreamDriver(deps)`。`thread-stream.ts` の header のとおり `transition → fx → issued → effect`、`connect` は同期で `dialed` を dispatch。依存（ソケット工場・タイマー・jitter・pull）は注入。45 秒の tick は合図・板のメッセージで戻す。
- `useThreadStream({ threadID, lastSeenNo, queryKey, fetchPage })`: pull は `GET /api/threads/:id/posts?after=lastSeenNo`（`hasMore = nextAfterNo !== null`、続きは automaton がもう一度 pull する）。結果を `services/realtime/thread-cache.ts` の `appendPosts` で `setQueryData`。`until`（閉区間）は `pull` effect が `afterNo` しか持たないので使わない（domain への要望として報告）。
- `useBoardStream({ board, sort, queryKey, refetch })`: 同じ automaton を `initialStream(0)` で動かし、`signaled` は送らない（pull = 一覧の取り直し）。板のメッセージは `services/realtime/board-cache.ts` の `applyBoardBatch` で `setQueryData`（postCount の大きい方を残す）。
- hook は query key と fetcher を引数で受ける（query は UI ストリームの持ち物）。

---

## Task 1: `specs/room.qnt`

- module `threadRoom`（`room.ts` の写し）: vars `stored`、`sockets`、`seen: socket → 最大 lastNo`、`committed`、飛んでいる notify。actions: `commit`、`notify`（遅延・重複・順序入れ替え・失敗）、`accept`、`message`（偽の lastNo を送る）、`close`、`hibernate`（何もしない: 状態はフィールドに無い）。
  - invariants: `storedMonotone`、`storedWithinCommitted`、`seenWithinCommitted`（偽の合図が届かない）、`helloCatchesUp`（静かな状態で接続中のソケットは `stored` を知っている）
  - bug instances: `bugStoreLatest`（max でなく上書き）、`bugRelay`（クライアントのフレームを中継）、`bugNoHello`
  - witnesses: `neverBroadcast`、`neverHello`
- module `boardBatch`: vars `pending`、`alarm`（runtime の alarm）、`memAlarm`（bug 用のメモリ上の印）、`latest`（ghost）、`views`（接続中のクライアントの表示）。actions: `notify`（順序入れ替え・重複）、`fireAlarm`、`hibernate`、`connect`（接続時は一覧を取り直す = `latest` を読む）
  - invariants: `noStrandedBatch`（保留があれば alarm が張られている）、`viewWithinLatest`、`viewMonotone`（クライアントは postCount の大きい方を残す）、`caughtUpWhenQuiet`
  - bug instances: `bugAlarmFlagInMemory`、`bugClientReplaces`
  - witnesses: `neverFlush`、`neverMergedBatch`

## Task 2: `board-batch.ts`（表テスト → 実装）

State: `idle{pending, alarm}` / `queued{pending, alarm}` / `flushing{batch}`。Event: `notify{change}` / `alarm`。Effect: `storePending` / `setAlarm` / `clearPending` / `broadcast`。同じ `notify` を 2 回通しても保存される保留が変わらないことを表で示す（`retryable()` の前提）。

## Task 3: 純粋な部品（表テスト）

`route-signal.ts`、`admission.ts`、`origin.ts`、`wire.ts`（DO → クライアントのフレームの encode と、クライアントでの zod decode）、`thread-cache.ts`、`board-cache.ts`。

## Task 4: RoomDO（Workers テスト → 実装）

`test/workers/room.workers.test.ts`: accept と hello、notify → broadcast、古い notify は何も送らない、storage から組み立て直す、クライアントのフレームを無視、ping → pong、上限で 429、板の notify は alarm でまとめて送る、close。

## Task 5: RealtimeService（node テスト、fake namespace）

stub 名と retry の値、`waitUntil` と `console.error`、Origin、426、429 → `RateLimitedError`、例外 → `RealtimeUnavailableError`。

## Task 6: クライアントのドライバと hook

`stream-driver.test.ts`（fake socket・fake timers・effect の順序）、`use-thread-stream.test.ts` / `use-board-stream.test.ts`（jsdom、`renderHook`、`setQueryData` の結果）。

## Task 7: mutator と仕上げ

`mise exec -- pnpm exec mutator --since main --include 'apps/web/src/server/services/realtime/**'`。生き残りを潰し、never-default は理由付きで accept。`pnpm typecheck && pnpm lint && pnpm test && pnpm test:workers`。

## 結果

- quint（`--max-samples 10000 --max-steps 30`、`threadCorrect` / `boardCorrect` の `safety` は 50000 / 40 でも）: `safety` は両方とも反例なし。bug instance 5 つ（`threadBugStoreLatest` / `threadBugRelay` / `threadBugNoHello` / `boardBugPendingInMemory` / `boardBugClientReplaces`）と witness 5 つはすべて破れる（設計どおり）。
- mutator（`mise exec -- pnpm exec mutator --since main`）: 差分の 349 mutant で score 100%（Killed 323、RuntimeError 8、Ignored 18）。accept は 16 件（never-default 9、何もしない case ラベル 2、等価 5）。RuntimeError 8 件は `wire.ts` の zod schema（`discriminatedUnion` の判別子）を壊した mutant で、module の読み込みで落ちる（テストは失敗するので検出済み）。
- `src/realtime/**`（ドライバ・hook）は `mutator.config.json` の include の外。一時的な vitest 設定で同じ mutator を回し、生き残りは等価 2 件（`settle` の catch、`hasMore` 省略）と never-default 2 件だけ。
- Workers テスト（`pnpm test:workers`）: RoomDO 12 件、RealtimeService を本物の `env.ROOM` で 2 件、`createApp` を通した `/ws` の 101 と 403 で 2 件。workers-sdk#16850 の回避策は要らなかった（0.2）。
- ずれ: durabcast は継承しない（DO の alarm は 1 つで、durabcast の autoClose alarm が板のまとめ送りとぶつかるため。設計書 §2.4 と違う）。
