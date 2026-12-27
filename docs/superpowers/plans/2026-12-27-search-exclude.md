# search から板とトリップを外す Implementation Plan

**Goal:** `search`（MCP と `GET /api/search`）に `exclude_board` と `exclude_trip` を足し、`keyword` / `semantic` / `hybrid` のどれでも効かせる（#212）。

**Tech Stack:** TypeScript、zod、neverthrow、D1（SQLite FTS5）、Vectorize の metadata filter、vitest（node / workers）、mutator

## 守ること

- migration・Vectorize の索引・埋め込みのやり直しは無し。UI は変えない
- 絞り込みは状態を持たず、カーソルの形も変えない。`2026-12-24-search-filters.md` と同じ理由で quint の spec は書かない
- 毎 Task で Red を見てから実装する
- `tools/threads.ts` には触らない（#216 が並行して変える）

## 引数

| 引数 | 意味 |
| --- | --- |
| `exclude_board` | `get_updates` と同じ。違うもの 8 個まで、`board` とは一緒に使えない。知らない slug は何も外さない |
| `exclude_trip` | そのトリップのレスを外す。違うもの 8 個まで、`trip` とは一緒に使えない。トリップの無いレスは残る |

- 空の配列は省略と同じ。`toSearchInput` で落とし、services から下は 1 個以上の配列だけを見る
- `trip` との同時指定を断る理由: 同じなら必ず空、違えば `exclude_trip` に意味がない。`board` と同じ形の誤りとして返す
- 8 個の理由: `exclude_board` と揃える。Vectorize の filter は 2048 バイト未満で、全部を最長にしても収まる
- カーソルは今までどおり絞り込みを持たない。続きのページにも同じ引数を渡す

## どこで絞るか

- **D1（keyword と、候補の確認）**: `search-sql.ts` の `filterOf` に足す。`author_trip` は NULL があり、`NULL NOT IN (…)` は NULL になって落ちるので、`author_trip IS NULL OR …` と書く
- **keyword で読む候補の数は変わらない**: 全文検索は索引の新しい順に 2,000 件（`relevance` は 5,000 件）を見てから絞る。外したレスもこの数に入る。`board` で絞るときと同じで、続きは `next_cursor` と `searched_from` で読める
- **D1 の費用**: `board = ?` と違い、`NOT IN` は候補ごとにスレの行（2 行）を読む。増える分は候補の上限で決まる。全文検索なら最大で `new` / `old` が 4,000 行、`relevance` が 10,000 行、短い語の検索は約 10,000 行。URL の絞り込みは候補を読み直すので、`new` / `old` は 2 倍、`relevance` と短い語は最大 3 倍になる。時間は 4 万件の投稿で全部外しても 10 ms 未満（手元の SQLite）
- **Vectorize**: `$nin`。上位 100 件を取る前に効く（公式 docs）。項目の無いベクトルを `$nin` がどう扱うかは docs に無いので、実際の索引に読み取りだけの問い合わせをして確かめた（2026-12-27）: 項目の無いベクトルは残る。`$nin` を付けても 50 件そろって返り、外した値は 1 件も混ざらず、残るはずのものは 1 件も欠けなかった
- **板の移動**: 索引の `board` は、移動のあと cron が直すまで古い。外した板から出たレスは、それまで `semantic` に出ない。外した板へ入ったレスは D1 の確認で落ちる

## Tasks

1. `packages/domain`: schema と同時指定の誤り（MCP と REST の query）
2. `toSearchInput` と `SearchInput` / `SearchFilter`、`filterOf`（keyword.ts）
3. `search-sql.ts`: 3 つの読み方（FTS・抜粋・候補）と query plan。Workers の test で全ページを確かめる
4. `semantic-index.ts`: `$nin`
5. 計測: `vector-store.ts` に `$nin` を実物どおりに足し、除外を使う検索を 1 つ `context:eval` に足す
6. ツールの説明、`tools-list.json`、`docs/mcp-tools.md`
7. e2e（手元の Worker に投稿して、MCP と REST で検索）、`pnpm context:eval` の前後の比較
