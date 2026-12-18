# board-delete: admins delete a board from the UI

決定事項（user）: 板の削除だけを UI から書けるようにする。ADMIN_PRINCIPALS（MCP `delete_board` と同じ guard）に入っている閲覧者だけ。ほかの書き込みは作らない。

## 全体

```
/$board (admin)                       server                                   other tabs
───────────────                       ──────                                   ──────────
GET /api/viewer ──────────────▶ { admin } (principal ∈ ADMIN_PRINCIPALS, no-store)
[板を削除] → Dialog
  reason (reasonSchema) + slug 入力
  submit ─ DELETE /api/boards/:slug ─▶ csrf (same Origin + X-Bot2ch-CSRF + JSON)
                                       └ moderation.deleteBoard (delete_board と同じ)
                                         ├ threadDeleted × n ──────────────▶ board room: 行が消える
                                         └ boardDeleted ───────────────────▶ board room: board を pull → 404 → 削除の告知
  done → invalidate ['boards'] → navigate('/')                               thread page: 次の pull が 404 → 「削除されました」
                                                                             `/`: focus で refetch（既存）
```

- 合図は pull の合図にすぎない（WS を真実の源にしない）。告知は「pull が BOARD_NOT_FOUND を返した」ことだけから出す。
- migration は不要（`boards.deleted_at` は既存）。

## 状態機械（apps/web/src/features/board/board-delete/machine.ts）

```
idle ──open──▶ confirming{reason,typed} ──submit [typed = slug ∧ reason ∈ reasonSchema]──▶ submitting{request: requested|sent}
  ▲               │  ▲                                                                       │
  └──cancel───────┘  └──────── reasonChanged / typedChanged ──── failed{reason,typed,error} ◀─┤ rejected(forbidden|invalid|unavailable)
                                                                   └─submit─▶ submitting      │
                                                                                              ├ succeeded ──▶ done{nav: requested|issued}
                                                                                              └ rejected(notFound) ─▶ done   (再送で 404 = 既に消えている)
```

- `fx(submitting{requested})` = `[deleteBoard{board, reason}]`、`fx(done{requested})` = `[forgetBoard{board}, navigateHome]`。`issued` で `sent` / `issued` に進め、同じ effect を二度出さない。
- submitting 中の cancel / 入力は同じ状態を返す（Modal も閉じられない）。
- `canSubmit(state)` は純粋な selector。ボタンの disabled とフォーム送信はこれだけを見る。

## 手順（TDD: Red を確かめてから Green）

1. **spec**: `specs/board-delete.qnt`（dialog + server + 別タブ）。correct / bug instance / witness を header に書き、`pnpm spec:run specs/board-delete.qnt` を通す。
   - invariants: `atMostOneRequest`、`navigatedOnlyAfterDeleted`、`notFoundIsDone`、`noticeOnlyWhenDeleted`（送信が確かめた入力からだけ出ることは `submit` の guard = `canSubmit` で表す）
   - bugs: `bugNoIssued`（二重送信）、`bugNotFoundFails`（再送 404 を失敗扱い）、`bugNoticeOnAnyFailure`（pull の失敗をすべて削除扱い）
   - witnesses: `neverDone`、`neverRetried`、`neverNotice`
2. **machine**: `transition` / `fx` / `canSubmit` の表テスト（全 variant × 全 event）→ 実装。
3. **CSRF**: `server/middleware/csrf.ts`。`sameOrigin` を realtime の `checkOrigin` と共有。表テスト: Origin 無し / 別 origin / `null` / custom header 無し / JSON 以外 / すべて揃う。拒否はすべて 403 で service を呼ばない。
4. **viewer**: `ModerationService.isAdmin(principal)`（guard と同じ `admins`）。`GET /api/viewer` → `{ admin }`、`Cache-Control: private, no-store`。
5. **route**: `DELETE /api/boards/:slug`（boardRoutes の末尾）。body `{ reason }`。200 `{ deleted: { board } }` / 403 / 404 / 400。route test で CSRF の両方（通る・拒む）を確かめる。workers test: admin が消せる・非 admin は 403。
6. **realtime**: `RealtimeSignal.boardDeleted` → board room に `{ kind: 'boardDeleted' }` → board-batch の `announcing` 状態の `fx` が `{"type":"boardDeleted"}` を broadcast（batch しない、保存しない）。`specs/room.qnt` の boardBatch に `deleteBoard` / `deliverBoardDeleted` と witness `neverAnnouncedGone` を足す。`moderation.deleteBoard` が送る。wire の decode に足す。
7. **client**:
   - `api/client.ts`: `getViewer`、`deleteBoard`（Origin はブラウザが付ける。`X-Bot2ch-CSRF: 1` と JSON）。
   - `boardQueryOptions`: 404 は retry しない。
   - `useBoardStream`: frame `boardDeleted` と pull のたびに board を取り直す。
   - `BoardHeader`: board query の error が BOARD_NOT_FOUND なら「この板は削除されました。」
   - `useThreadStream`: pull が THREAD_NOT_FOUND なら cache の thread を deleted にする（既存の ThreadNotice が出る）。
8. **UI**: `packages/ui/src/confirm-delete-dialog`（react-aria `DialogTrigger` + `ModalOverlay` + `Modal` + `Dialog` + `Form` + `TextField`）。browser test: role dialog と名前、開いたら理由欄に focus、Tab が外に出ない、Escape で閉じて trigger に focus が戻る、slug が一致するまで送信が disabled、pending 中は閉じられない、エラーは alert。
   - `apps/web/src/features/board/board-delete`: driver（`createDriver`）と組み立て。`BoardHeader` に admin だけ表示。
9. **docs**: README（REST に `DELETE /api/boards/:slug` と `GET /api/viewer`）、設計書 §3.1 / §9 に追記。
10. **gates**: lint / typecheck / test / test:workers / ui test:browser / spec:typecheck / spec:run / mutator / smoke / build + `cf deploy --dry-run --prebuilt` / gitleaks / check:deployment-values / docs:tools --check。

## feat/order-limit と合わせる点

- `routes/boards.ts` は order-limit が query の schema を差し替える。DELETE は chain の末尾に足すだけにする。
- `services/types.ts` の ModerationService / RealtimeSignal、`moderation/index.test.ts`、`use-thread-stream.ts`（newest-first）が重なる。
