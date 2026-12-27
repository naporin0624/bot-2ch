# `drift:measure` の残りを直す（#231）Implementation Plan

**Goal:** #228 で標本を使う前に、PR #230 の review で残った 5 件を直す。#223 に載せた数字は変えない。Worker は変えない。

| # | 直すこと | 決めたこと |
| --- | --- | --- |
| 1 | `--sample-to` の行き先 | 実パスの親フォルダを上までたどり、どれかに `.git` があるか、この clone の worktree と `dev`・`ino` が同じなら断る。別の clone と firmlink（`/System/Volumes/Data`）はこれで止まる。`ino` は 2^53 を超えるので bigint で比べる |
| 2 | SQL のテスト | 文を `scripts/lib/thread-drift-sql.ts` に移し、全 migration を当てた SQLite（`sqlite.fixture.ts`）で動かす。件数の文とレスの文は別々に確かめる |
| 3 | 1 行目の件数 | 期間内のレスと、期間内にレスのあるスレだけを数える。`--since` を渡したときはその時刻も出す |
| 4 | 時刻の読み方 | `scripts/lib/rfc-3339.ts` に 1 つ置き、`d1:usage` と共有する。中身は domain の `isRFC3339`（無い日付と 24 時も断る） |
| 5 | R2 にある 1 番 | R2 は読まない。D1 にある先頭で見つからなければ `no` ではなく `?` とし、件数を 1 行目に出す。2026-12-28 の本番には 0 件なので、bucket を読む道具は足さない |

## 手順

1. 5 件を順に Red → Green で書く。SQL は `deleted_at IS NULL` を外して落ちることを見る
2. #223 と同じ引数で直す前後の出力を比べ、公開した数字とも比べる
3. `docs/development.md` を直し、検査 → PR → review → merge。デプロイは無い
