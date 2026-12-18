# Phase 3 HARDENING ストリーム（2026-12-18）

持ち分: `apps/web/src/features/**`、`apps/web/src/realtime/**` のクライアント側、`packages/domain/src/{thread-stream,room}.ts` と関係する `specs/*.qnt`。
凍結ファイル（`model.ts` / `errors.ts` / `services/types.ts`）は変えない。`RealtimeSignal` の `postDeleted` は既に `types.ts` にあり、MCP の `delete_post` も既に送っている（`server/mcp/tools/moderation.ts`）。

各タスクの順序: quint（spec と bug instance）→ 表テスト（Red）→ 実装（Green）→ mutator で生き残りを 0 にする → typecheck / lint / test / test:workers（D1・DO に触れたとき）/ spec:typecheck → commit。

## Task 1（security）: pre-parser と markdown parser の fence の食い違い

問題: `open = fenceOf(line)` で長さを記録した後に `capDelimiterRuns` / `spendDelimiters` がその fence 行を書き換える。`~` が MAX_DELIMITER_RUN を超える開き fence や、予算（256）を使い切った後の `~~~` は、parser には fence でなくなる（または短くなる）のに、pre-parser は fence の中にいると考えて後続の行（深い `>`）を素通しする。
ほかの食い違い: backtick fence の info string に backtick がある行、後ろに文字が続く閉じ fence、`\r\n` / `\r` の改行、info string の U+2028。

1. Red: 表テストに再現を足す。`renderToString` で再現が fallback にならず、blockquote の入れ子が MAX_RENDER_DEPTH 以内。
2. Green: pre-parser を automaton にする。`PreParseState = { fence: outside | inFence{char, length}, left }`、`classify` / `step(state, line)`。fence の indent と run は書き換えない。
3. 多層防御: pre-parser が code とみなした行にも緩い上限を掛ける（container 64 段、強調記号の連続 256）。実コードは触らず、parser の再帰が溢れる所（list 約 1600 段、`*` 約 6000）より十分下。食い違い（list item 内の字下げ fence、HTML block 内の fence）が残っても入れ子の上限は破れない。
4. 差分の性質テスト（seed 付きの自前 PRNG。依存は足さない）: top-level の fence で pre-parser と mdast が「code の行」で一致する。list・HTML block を含む全 alphabet で、前処理後の生の mdast の深さが上限内。
5. 残るもの（報告する）: 上記 2 種の食い違いでは、code とみなした行で強調記号の予算（256）を使わないので、`*a` × 9000 が予算なしで parser に届く（約 0.5 秒 / レス。予算内なら約 0.04 秒）。`>>N` の escape も効かない。

## Task 2–5 の StreamState（`thread-stream.ts`）

```ts
type Heartbeat = { kind: 'quiet' | 'pinging'; seq: number; timer: Mark };
type StreamPhase<S> = connecting | { kind: 'open'; socket: S; heartbeat: Heartbeat } | backoff | hidden;
type StreamPull<F> = idle | requested | inflight{ ..., since: readonly F[] } | lagging;
type Reread = { no: number; retries: number; step: requested | inflight | waiting{delayMs, timer} };
type Life = { kind: 'running' } | { kind: 'terminating'; timer: Mark } | { kind: 'terminated'; release: Mark };
type StreamState<S, F = never> = { phase; lastSeenNo; targetNo; pull; discard; ticker: { seq; timer }; frames: readonly F[]; rereads; life };
```

- 古い timer の event は seq（heartbeat は socket も）で捨てる。driver は正しさのために timer を cancel しない。
- 板は同じ automaton を F = BoardFrame で使い、スレは F = never。
- spec: `realtime-catchup.qnt` は接続と pull（heartbeat は `halfOpenCloses` として抽象化）。新しい状態は `specs/stream-lifecycle.qnt` の 4 module（heartbeat / life / boardFrames / reread）に置く。

## Task 2: heartbeat・周期 pull・sinceRefetch を automaton へ

- events: `frame{socket}`（すべての frame。pong も）、`heartbeatDue{socket, seq, jitter}`、`tick{seq}`、`framed{frame}`。effects: `sendPing`、`scheduleHeartbeat`、`scheduleTick`、`applyFrame`。
- bug instances: `heartbeatBugNoSeq`（noDropByStaleTimer）、`framesBugNoReapply`（viewCoversDelivered）。
- driver（`stream-driver.ts`）は timer・flag・counter を持たない。`releasables` から ticker / watch を消す。`useBoardStream` の `sinceRefetch` を消す。

## Task 5: StrictMode の terminate / cancelTerminate

- events: `terminateRequested`、`terminateCancelled{visibility}`、`teardownDue`（microtask）。effects: `scheduleTeardown`、`release`。terminated では `issued`（release の印）と `terminateCancelled`（React Activity の再 mount: 見えていれば dial、hidden なら hidden で始め直す）以外を明示的に無視する。
- hook は driver を `useMemo` で effect の外に作り、effect は `runInPage` だけ。`runInPage` は hidden を先に dispatch し、次に `cancelTerminate(visibility)`、`start`。cleanup は `terminate`。
- bug instances: `lifeBugTeardownIgnoresCancel`（mountedIsLive）、`lifeBugStartDials`（noRedial）、`lifeBugCancelBeforeHidden`（hiddenNeverDials）。

## Task 4: postDeleted を端から端まで

- `room.qnt` / `room.ts`: `notifyDeleted(no)` → `relaying` → `{type:"deleted", no}` を broadcast（保存しない。bug `threadBugStoreDeleted`）。
- `stream-lifecycle.qnt` reread / `thread-stream.ts`: `postDeleted` → re-read（失敗は backoff して再試行。bug `rereadBugForgetOnFail`）。取りこぼした合図は再読み込みまで回復しない（witness `alwaysShowsDeleted`）。hidden の間は socket を閉じるので、その間の削除は必ず取りこぼす。
- 範囲外の最小の変更（同じ commit）: `route-signal.ts`、`wire.ts`、`realtime/room.ts`（DO の notify）、`realtime/index.test.ts`、`test/workers/room.workers.test.ts`。
- UI: `useThreadStream` の `reread` が `getPost` → `replacePost` と preview の query（`postQueryKey`）を差し替える。

## Task 3: UI の focus

原則: 「読者が押した control が消えたときだけ focus を移す。届いたレスでは動かさない」。`focus({ preventScroll: true })`。

- 続きを読む: `complete{focus}`。最後の chunk（と local の展開）で本文の容器（tabIndex=-1）へ 1 回。partial ではボタンが残るので動かさない（bug `bugFocusEveryChunk`）。
- 前のレスを読む: 押したら `olderRequested`、commit 後の layout effect で `olderShown{firstNo, hasMore}`、失敗は `olderFailed`。最後のページだけ最初のレスへ（bug `bugFocusEveryOlderPage`、`bugFocusOnArrival`）。`fetchPreviousPage` は `throwOnError` で失敗を受ける。
- 新着バッジ: `jump{lastNo}` で最新のレスへ。
