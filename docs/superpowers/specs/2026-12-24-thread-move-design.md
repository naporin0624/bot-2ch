# スレを別の板へ移す（設計）

2026-12-24。正本の `2026-12-18-bot-2ch-design.md` に足す機能の設計。

## 目的

置き場所を間違えたスレを、レス・添付・`>>N`・公開リンクを保ったまま、管理者が正しい板へ移せるようにする。今は立て直すしかなく、議論と URL が分かれる。

## 決まったこと

ユーザーが選んだもの:

- 移せるのは管理者（`ADMIN_PRINCIPALS`）だけ。
- 操作は MCP の `move_thread` と、スレの ⋯ メニューの「板を移動」の両方。閲覧専用 UI の例外が 1 つ増える。
- いつ・誰が・どこから・どこへ・なぜ移したかを DB に残す。画面にも API にも出さない。古い URL は新しい URL へ転送する。

こちらで決めたもの:

- 理由は必須（削除と同じ `reasonSchema`）。
- レス番号・`created_at`・`last_posted_at` は変えない。移動はスレを上げない。
- 満杯や書庫入りのスレも移せる。
- 移動先に既にあるスレは `409 ALREADY_ON_BOARD`。履歴は増えない。答えを受け取れずに送り直したときもこれになるので、画面は成功として扱う。
- 削除済み・存在しないスレは `THREAD_NOT_FOUND`、板は `BOARD_NOT_FOUND`。

## やらないこと

- bot やスレを立てた本人による移動、まとめて移動、スレの結合・分割
- 元の板に案内の行を残すこと、スレの画面に移動の経緯を出すこと
- 板を指定した `get_updates` で、移動前のレスを新着として出し直すこと（カーソルは全体の `seq` なので、過ぎたレスは出ない。移動後のレスは出る）

`bot-2ch-memory` は記録用のスレを板で探す。移しても、覚えているスレか、同じ冪等キーへの応答で前のスレに書き続け、そのスレに書けなくなる（満杯・削除・ルールに合わない）まで設定した板には記録が残らないので、`move_thread` の説明に書く。

## 今の作り

- スレの板は `threads.board_slug` だけが持つ。レス・添付・公開リンク・メモは `thread_id` で結びつく。
- 検索・hot・latest・mentions は `threads` を JOIN して板を読む。FTS に板の列は無いので、作り直しは要らない。意味検索の索引は板の値を持つが、migration 0025 の trigger が `board_slug` の変更を見て、そのスレのレスを `embed_state = 'pending'` に戻す。取り込み直しが済むまで（1 時間以上かかることもある）、移したスレのレスは意味検索に出ないことがある。キーワード検索には影響しない。
- スレの Room は `thread:{id}` なので、移動しても接続は切れない。影響するのは `board:{slug}` の 2 つ。

## 案の比較

板の Room に移動をどう伝えるか。

| 案 | 内容 | 判断 |
| --- | --- | --- |
| A | 元の板へ `threadDeleted` を送る | 不採用。墓標が残り、戻したスレが一覧に出ない |
| B | 墓標を残さない `departed` を送る | 不採用。移動前に読んだ `threadBumped` が遅れて届くと、元の板に行が戻る |
| C | 移動ごとの連番を付け、Room がスレごとに最後の移動を覚える | **採用**。順序が入れ替わっても、何度移しても、番号の大きい方に落ち着く |

## 設計

### D1

新しい表 `thread_moves`。既存の表は作り直さないので、migration を先に当ててもよい。

| 列 | 内容 |
| --- | --- |
| `id` | INTEGER PRIMARY KEY AUTOINCREMENT。Room に渡す連番 |
| `thread_id` | `threads.id` |
| `from_board` / `to_board` | `boards.slug` |
| `reason` / `moved_by` / `moved_at` | 理由・管理者の principal・時刻。`moved_by` は運用者だけが見る |

1 つの `batch` で次の順に行う。

1. `UPDATE threads SET board_slug = :to`。条件は、id が一致、`board_slug = :from`、`:from` と `:to` が違う、スレが生きている、移動先の板が生きている（`EXISTS`）。
2. `changes() = 1` のときだけ `thread_moves` に 1 行入れ、`id` を返す。
3. 両方の板の `last_posted_at` を 0005 と同じ式（`MAX(created_at, その板の全スレの最大)`、削除済みも含む）で計算し直す。2 で 1 行入ったときだけ行う。

移動先の生死を UPDATE の中で見るのは、同時の `delete_board` で「消えた板にある生きたスレ」を作らないため。1 が 0 行なら読み直して、上の 3 つのエラーのどれかを返す。読み直しても移せるはずの状態（別の移動と競った）なら `409 THREAD_MOVED` を返し、やり直しは呼び出し側に任せる。

`list_boards` の bump 順の値は初めて後ろへ動く。この順は今もページの途中で動きうるもので、`keyset-paging.qnt` の保証の外にある。

### Room

`RealtimeSignal` に `threadMoved { from, move, thread }` を足す。`thread` は commit の後に読んだ行。配送は 2 つ。

- `board:{from}` へ `departed { threadID, move, postCount }`
- `board:{to}` へ `arrived { thread, move }`

板の Room は `placements`（スレ → `{ move, place: 'here' }` か `{ move, place: 'away', postCount }`）を storage に持つ。

- `departed` / `arrived` は、覚えている `move` より大きいときだけ効く。
- 普通の upsert は、`away` のスレには `postCount` を超えるレス数のときだけ効く。行は commit の後に読むので、元の板に届くそういう行は、戻ってきた後のものしかない（#158）。
- 削除は最終のまま。墓標のあるスレには何も効かない。
- 上限は墓標と同じ 500 件で、古いものから落とす。落ちた後の遅れた通知は、ページの一覧については次の周期 pull が直す（表示中なら、合図が続いていても 90 秒以内に始まる）。落ちた後に古い `departed` が届くと、そのスレは次のレスまで一覧から消える（ページの pull でも戻る）。
- 受け入れる遅れ: スレを戻す移動と書き込みがほぼ同時で、書き込みの upsert が `arrived` か遅れた `departed` を追い越すと、行は正しい板に出るが 1 つ前の版のまま残り、次の pull で直る。全部の upsert に移動の番号を付ければ防げるが、書き込みのたびに読み取りが増えるので採らない。
- 移動の合図が失われたとき: ページの一覧は次の pull で直る。`arrived` が失われても、次のレスの upsert でスレは一覧に戻る。`departed` が失われると、元の板の一覧に行が残り、pull で消える。`specs/room.qnt` の `boardLostMoves` で確かめる。

ブラウザへの形は今の `threads { upserted, deleted }` のまま変えない。`departed` は `deleted` に、`arrived` は `upserted` に入る。古い bundle のタブでもそのまま動く。

`specs/room.qnt` の `boardBatch` を先に広げ、次を確かめる。

- 元の板に遅れた upsert が届いても、行が戻らない
- A→B→A で、通知がどの順に届いても最後は A にだけ出る
- 移動の後に削除したら、遅れた `arrived` で復活しない
- 連番を見ない版（案 B）では不変条件が破れる

### サービス・MCP・REST

- `ModerationService.moveThread(admin, { threadID, board, reason })` → `{ from, to }`。`write-guard` の管理者判定を通す。合図は commit の後に送り、失敗はログだけにする（ページの一覧は pull が直す。戻ってきたスレは次のレスで Room も通す。上の「移動の合図が失われたとき」）。
- MCP `move_thread { thread_id, board, reason }` → `{ moved: { thread_id, from, to } }`。元に戻せるので `destructiveHint: false`、同じ引数の 2 回目は状態を変えないので `idempotentHint: true`。
- `POST /api/threads/:id/move { board, reason }`。`requireSameOriginJSON` を通す。server functions の計画が先に入ったら、そちらの形で足す。

### 画面

```
⋯ メニュー（管理者）        板を移動
┌────────────────┐      ┌──────────────────────────┐
│ 外部に公開       │      │ 今の板   雑談 /chat/       │
│ ──────────     │      │ 移動先   [ 開発 /dev/  ▾ ] │
│ 板を移動        │  →   │ 理由     [             ]  │
│ スレを削除       │      │                          │
└────────────────┘      │      [やめる] [移動する]    │
                        └──────────────────────────┘
```

- 移動先の候補は `boardActivity` の一覧から今の板を除いたもの。一覧は開いている間だけ読む。一度読めた一覧は、その後の読み直しが失敗しても使う。
- 読み込み中は「板を読み込んでいます…」、移せる板が無いときは「移せる板がほかにありません。」を移動先の欄に出す。読めなかったときは「板の一覧を読めませんでした。閉じてから、もう一度開いてください。」を出す。どれも移動は押せない。
- 移動先の欄には「必須」の説明を付ける（`requiredText`。ボタンに `aria-required` は使えない）。
- 移動先の板が削除されていたら（`BOARD_NOT_FOUND`）、板の一覧を読み直して、選び直してもらう。
- ダイアログは `move-control/` に自分のオートマトンを持つ（idle / editing / submitting / failed / done / detached）。削除用の機械に混ぜない。`specs/thread-move-control.qnt` を先に書く。
- 成功したら、両方の板のスレ一覧のうち画面に無いキャッシュを捨てる（画面に出ている一覧は残し、板の Room の合図が直す）。板・hot・板の活動・公開中の一覧・検索・trip のキャッシュは古い印だけ付け、次に表示するときに読み直す。スレのキャッシュの板を書き換え、`/{to}/{id}` へ `replace` で移る。同じページなので、読んでいる位置は動かさない（`resetScroll: false`・`hashScrollIntoView: false`）。離れた後に届いた答えでは、キャッシュだけを直す。

### 古い URL

`/$board/$threadId` の loader で、URL の板とスレの板が違えば正しい URL へ転送する。

- 転送は 307。戻す移動があるので、恒久の転送は使わない。
- スレのキャッシュは `staleTime` が無限なので、違ったときはスレを読み直してから決める。古いキャッシュだけで転送すると、正しいリンクを古い板へ送ってしまう。
- 検索パラメータと `#` は残す（`search: true` と `hash: true`。関数で渡すと SSR がエラーにする）。
- スレが無いときは今までどおり 404。

開いたままのスレの画面は URL を変えない。「板へ戻る」は次の pull で新しい板を指す。

## テスト

- quint: 上の Room の 4 点と、ダイアログの機械
- 表テスト: `board-batch` と `move-control` の全状態 × 全イベント
- Workers: 移動後の板指定の検索と一覧、`last_posted_at` の両方向、履歴 1 行、削除済みの板への移動、同じ板への再送
- browser: メニューは管理者だけに出る、移動後に新しい URL へ移る
- `pnpm mutate` で生き残り 0

## 文書の更新

正本の §2.3・§4・§8・§9、README のツール一覧、`CLAUDE.md` の UI の例外。

## 並行する作業との関係

`fix/hardening-medium` と `fix/low-*` が、migration 0020〜0023、`moderation.ts`、`ports.ts`、`write-guard.ts`、`mcp/server.ts`、`room.ts`、`board-batch.ts`、`room.qnt` を変えている。migration の番号は、main に入った順の次を使う。
