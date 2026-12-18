# Phase 3 HARDENING ストリーム（2026-12-18）

持ち分: `apps/web/src/features/**`、`apps/web/src/realtime/**` のクライアント側、`packages/domain/src/{thread-stream,room}.ts` と関係する `specs/*.qnt`。
凍結ファイル（`model.ts` / `errors.ts` / `services/types.ts`）は変えない。`RealtimeSignal` の `postDeleted` は既に `types.ts` にあり、MCP の `delete_post` も既に送っている（`server/mcp/tools/moderation.ts`）。

各タスクの順序: quint（spec と bug instance）→ 表テスト（Red）→ 実装（Green）→ mutator `--since phase-3` で生き残りを 0 にする → typecheck / lint / test / test:workers（D1・DO に触れたとき）/ spec:typecheck → commit。

## Task 1（security）: pre-parser と markdown parser の fence の食い違い

問題: `open = fenceOf(line)` で長さを記録した後に `capDelimiterRuns` / `spendDelimiters` がその fence 行を書き換える。`~` が MAX_DELIMITER_RUN を超える開き fence や、予算（256）を使い切った後の `~~~` は、parser には fence でなくなるのに、pre-parser は fence の中にいると考えて後続の行（深い `>`）を素通しする。
ほかの食い違い: backtick fence の info string に backtick がある行（CommonMark では fence でない）、後ろに文字が続く閉じ fence（parser には中身）。

1. Red: 表テストに再現を足す（長い `~` fence + 深い `>`、予算切れ後の `~~~` + 深い `>`、info に backtick、閉じ fence + 文字）。
2. Red: `renderToString` で再現が fallback にならず、blockquote の入れ子が MAX_RENDER_DEPTH 以内であること。
3. Green: pre-parser を automaton にする。`PreParseState = { fence: outside | inFence{char, length}, left }`、`step(state, line) → { state, line }`。fence の開き・閉じ行は書き換えない。
4. 多層防御: 入れ子の上限（行頭の container marker が上限を超えた分の escape）は fence の状態にかかわらず全行に掛ける。食い違いが残っても入れ子の上限は破れない（本物の code の中では、上限を超えた marker の前に `\` が見えるだけ）。
5. 差分の性質テスト（seed 付きの自前 PRNG。依存は足さない）:
   - top-level の文脈（list・HTML block の外）の adversarial な行で、pre-parser と mdast（react-markdown に捕獲用の remark plugin を差す）が「code の行」で一致する。
   - list 内の fence・`<div>`・`> ~~~` を含む全 alphabet で、前処理後の生の mdast（depth-cap の前）の入れ子が上限を超えない。
6. 残る食い違い（list item 内の字下げ fence、HTML block 内の fence）は報告する。影響は `>>N` の escape と強調記号の予算だけ。

## Task 2–5 の StreamState の最終形（一度で決める）

```ts
type Heartbeat = { kind: 'quiet' | 'pinging'; seq: number; timer: Mark };
type StreamPhase<S> = connecting | { kind: 'open'; socket: S; heartbeat: Heartbeat } | backoff | hidden;
type Reread = { no: number; step: requested | inflight | waiting{delayMs, timer}; retries: number };
type Life = { kind: 'running' } | { kind: 'terminating'; timer: Mark } | { kind: 'terminated'; release: Mark };
type StreamState<S, F> = {
  phase; lastSeenNo; targetNo; pull: StreamPull<F>; discard;
  ticker: { seq: number; timer: Mark };   // 45 s の周期 pull
  frames: readonly F[];                    // 適用待ちの板の frame（issued で空にする）
  rereads: readonly Reread[];              // postDeleted の読み直し
  life: Life;
};
// pull inflight は `since: readonly F[]`（refetch 中に来た frame。pulled で frames に戻す）
```

- 古い timer の event は seq で捨てる（driver の cancel に頼らない）。
- 板は同じ automaton を F = BoardFrame で使い、スレは F = never。

## Task 2: heartbeat・周期 pull・sinceRefetch を automaton へ

1. quint（`realtime-catchup.qnt`）: open に heartbeat、`frame` / `heartbeatDue(seq)`、遅れて届く timer。bug instance `bugNoHeartbeatSeq`（seq を見ない → 生きている socket を落とす: `noDropWhileAnswered`）。
2. 表テスト: `frame` で quiet・seq+1・requested、`heartbeatDue` が一致すれば pinging（ping を送る）、pinging で一致すれば backoff（socket を discard）、一致しなければ同じ状態。`tick(seq)` も同じ。`framed`（板）で frames に積み、inflight なら since にも積む。`pulled` で since を frames に戻す。
3. fx: `scheduleHeartbeat{seq, delayMs}`、`sendPing{socket}`、`scheduleTick{seq}`、`applyFrame{frame}`。
4. driver: `held.watch` / `restartTick` / `sinceRefetch` を消し、effect を実行するだけにする。`useBoardStream` は `applyFrame` を dep で渡す。

## Task 5: StrictMode の terminate / cancelTerminate

1. quint: life（running → terminating → terminated、cancel で running）、teardownDue は running では無視、terminated は吸収。不変条件: 再 mount で socket を開き直さない（`noRedialOnRemount`）、terminate 後に資源が残らない。bug instance `bugTeardownIgnoresCancel`。
2. 表テストと fx（`scheduleTeardown`、`release`）。terminated では他の fx を出さない。
3. driver: `queueMicrotask` を dep で受ける。hook は driver を useMemo で effect の外に作り、effect で `terminateCancelled` + `start`（automaton が冪等にする）、cleanup で `terminateRequested`。

## Task 4: postDeleted を端から端まで

1. quint（`room.qnt`）: `notifyDeleted(no)` は保存せずに broadcast。`realtime-catchup.qnt`: `postDeleted(no)` → 読み直し（失敗したら backoff して再試行。取りこぼした合図は回復しないので eventual を主張しない）。
2. domain `room.ts`: `RoomSignal` に `{type:'deleted', no}`、event `notifyDeleted`、state `relaying`。
3. domain `thread-stream.ts`: event `postDeleted / reread / rereadFailed / rereadRetry`、effect `rereadPost{no}` / `scheduleRereadRetry`。
4. 範囲外の最小の変更（別 commit、報告に書く）: `route-signal.ts`（thread の部屋へ `{kind:'deleted', no}`）、`wire.ts`（frame の schema）、`realtime/room.ts`（notify の case）。
5. UI: `useThreadStream` の `rereadPost` が `getPost` → `replacePost` と preview の query（`postQueryOptions`）を差し替える。

## Task 3: UI の focus

原則: 「読者が押した control が消えたときだけ focus を移す」。`focus({ preventScroll: true })`。

- 続きを読む: complete になったら（ボタンが消える）本文の容器（tabIndex=-1）へ。partial ではボタンが残るので動かさない。
- 前のレスを読む: 押したら `olderRequested`、commit 後の layout effect で `olderShown{firstNo, hasMore}`。最後のページ（hasMore=false）なら最初のレスの article へ。失敗は `olderFailed`。
- 新着バッジ: `jump{lastNo}` で最新のレスの article へ（バッジは消える）。

1. quint: `read-more.qnt` に focus（bug `bugFocusEveryChunk`）、`thread-follow.qnt` に focus（bug `bugFocusOnArrival`、`bugFocusEveryOlderPage`）。不変条件: focus は読者の操作の後だけ、操作 1 回に 1 回。
2. 表テスト → 実装 → component テスト（jsdom）。
