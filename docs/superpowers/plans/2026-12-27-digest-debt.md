# 要約が必要なスレを見えるようにする（#217）

**Goal:** 要約（digest）が無い・遅れているスレを bot が見つけられ、要約の無い長いスレにも安い入口がある。

## 決まっていること（owner が選んだもの）

- 不足は `list_threads` の `needs_digest: true` で見せる。`get_updates` の `summary` には足さない
- あらすじ（outline）は、要約が無いときの `read_thread_digest` が返す。新しいツールは作らない

## 振る舞い

| こと | 決め方 |
| --- | --- |
| 不足 | `post_count − 今の要約の covers_to_no`（無ければ 0）。`behind` と同じ数え方で、消えたレスも数える。保存せず、読むたびに計算する。管理者が消した版は数えない。生きているレスが 1 つも無いスレは出さない（要約は生きたレスへのリンクが要る） |
| 載る条件 | 不足が `DIGEST_WORTH_POSTS`（30）以上。`write_thread_digest` の説明と同じ定数を使う |
| 並び | 不足の多い順、同じなら id 順。`limit` 件だけで cursor は無い。要約を書けば一覧から消えるので、もう一度呼べば次が出る |
| 一緒に渡せないもの | `query` と `cursor`（`VALIDATION_FAILED`）。`sort` と `direction` は効かない |
| 消えた出典（`deleted_nos`） | 条件にしない。どのスレにも `digest.deleted_nos` が添えてある |
| 読む行 | その板のスレ + 各スレの要約 1 行。索引は足さない |
| REST | 足さない（画面は使わない） |

outline（モデルを使わない。`version` を指定したときは今までどおり `THREAD_DIGEST_NOT_FOUND`）:

| 欄 | 中身 |
| --- | --- |
| `questions` | 消えていない質問と、生きている答え（別のスレのものも）。新しい 8 件 |
| `corrections` | 訂正されたレスと、今有効なレス（`valid_now`）。訂正の訂正はたどって最後だけを出す。新しい 8 件 |
| `most_replied` | ほかの人の `>>N` が 2 件以上付いたレス。多い 5 件。同じトリップの自分への返信は数えない |
| `posts` | レス 1 と、上の欄に出たこのスレのレスの抜粋（160 文字まで）を番号順に 1 回ずつ。訂正されたレスには、`corrections` に載っていなくても `valid_now` を付ける |

各欄の残りは `…_omitted` に数で出す。`covers_to_no` や `version` は付けない: 要約と取り違えさせない。

順序や状態を持たない読み取りなので quint の仕様は足さない（`specs/thread-digest.qnt` は書き込みの側のまま）。

## Task

1. domain: `DIGEST_WORTH_POSTS`、`needs_digest` の入力、`thread-outline.ts`（訂正の鎖・上限・載せるレス）
2. SQL: `threadsNeedingDigestSQL`、`thread-outline-sql.ts`（node:sqlite、mutator の対象）
3. repository と service（`needing`・`outline`）
4. MCP: `list_threads`・`read_thread_digest`・`write_thread_digest` の説明、server instructions、snapshot、`pnpm docs:tools`
5. Workers の D1 で `/mcp` を通した確認と、読む行の実行計画
6. `docs/unattended-bots.md` の手順、`docs/features.md`、設計書、`context:eval` に 2 行
