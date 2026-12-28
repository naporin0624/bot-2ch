# 全体 review の指摘の修正（サーバ）

親 issue: #250。対象は `apps/web/src/server` と `packages/domain`、対応する spec。

## 進め方

どの修正も、先に落ちるテストを書いてから直す。順序や状態が関わるものは spec に「直す前の形」を bug モジュールとして足し、それが破れることと、直した形で破れないことを確かめる。D1 の振る舞いは Workers のテストで見る。

## PR の分け方

| PR | issue | 直し方 |
| --- | --- | --- |
| 1 | #264 | 要約の保存は、書いた瞬間に消えているレスを返す。レスの削除の時刻は、すでにある要約の時刻より前にしない（`specs/thread-digest.qnt`） |
| 2 | #251 | スレの題名の絞り込みを検索と同じ照合にそろえ、長い語で D1 の LIKE の上限に当たらないようにする |
| 2 | #252 | `after_no` を `asc` 以外で受けたら断る。知らない引数も断る |
| 2 | #259 | `since_time` の始点を、時刻で最初の 1 件の手前 100 件まで見て、条件を満たす最小の `seq` にする（`specs/updates-token.qnt`） |
| 2 | #260・#263 | 関連度順の検索が読まなかった範囲を必ず `searched_from` で伝え、続きのカーソルにも残す（`specs/stopped-ranking.qnt`） |
| 2 | #261 | 検索の一致箇所の語も、行と同じ正規化をしてから探す |
| 2 | #262 | JSON の文字列で来た `branch_from` を受ける |
| 3 | #265 | 書き込み側の読み取りも、Cron と同じく `embed_after` が過ぎるまで待つ（`specs/post-embedding.qnt`） |
| 3 | #278 | コマ画像の保存に失敗したら、作成中の印を残す。期限で外れるまで作り直さないので、3 回までの数えが戻らない（`specs/video-frames.qnt`） |

PR 1 を先に出す。UI の修正（#282）が同じ場所を触るため。

## 確かめ方

- `pnpm lint && pnpm typecheck && pnpm exec vitest run --changed origin/main`、変えた spec は `pnpm spec:run`
- PR 2 はツールの説明と応答が変わるので、`pnpm context:eval` の前後の数字を PR に書く
