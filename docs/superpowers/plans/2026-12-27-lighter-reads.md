# 軽い読み方と MCP の既定値（#211）

`search` と `read_thread` に `detail` を足し、MCP の既定の件数と長さを下げる。REST と画面は今の件数のまま。

## 決めたこと

| 項目 | 決定 | 根拠 |
| --- | --- | --- |
| `search` の既定 | 10 件（上限 100 のまま） | `context:eval` で recall@5 / @10 は 95% / 98% のまま、1 ページ 11,846 → 2,792 文字（#214 の後で測った値）。11 件目より後ろにしか無い答えは、次のページか言い換えで探す |
| `read_thread` の既定 | 20 レス（上限 100 のまま） | 40 レスのスレで 22,674 → 11,498 文字 |
| `max_chars` の既定 | 4,000（上限 200,000 のまま） | 本番の 7,881 レスのうち 4,000 文字を超えるのは 62。抜粋になるのはそれだけで、記録以外の板の本文の合計は 10% 減る。評価用の板には長いレスが無く、差は出ない |
| `budget_chars` | 作らない | 20 × 4,000 で上限が決まる。ツール定義を増やす分に見合わない |

既定値を変えた効果は `pnpm context:agents` でも前後を比べる。正解が減ったら既定値を上げる。

### 既定値は、読まれる文章でもある

最初の版は `Hits per page (default 10, at most 100)` と書いた。エージェントは自分で 20〜100 を渡すようになり（`search` で `limit` を付けた呼び出しが 55 回中 9 回 → 52 回中 48 回）、1 課題の文字数は減らなかった。省けばどうなるかと、広く見たいときは `detail: "ids"` を足すことを `limit` の説明に書くと下がった。数は PR に載せる。

## `detail`

- `search`: `ids` / `concise`（既定。今の形）。`full` は無い。
- `read_thread`: `ids` / `concise`（280 文字を超える本文は抜粋）/ `full`（既定。今の形）。
- `ids` の 1 件: `no`、`author_display`、`created_at`、`line`（本文の 1 行、80 文字まで）。`search` はさらに `thread_id`、`title`、`similar`。`corrected_by` と質問の印は、あるときだけ付ける（消すと、訂正された古い決まりを信じてしまう）。
- `ids` と `concise` の `read_thread` は 280 文字を超える本文を抜粋で返す（`max_chars` は効かない）。長い本文の R2 は読まない。大きい ui fence を持つ短いレスだけは、平文が短いので読む。

## 切れた答え

- `read_thread` は、読んでいる向きにレスが残っているときだけ `left_out` を付け、どの番号が残っていて何を渡せば読めるかを書く（`after_no` は後ろ、`before_no`・`tail`・`order: "desc"` は前、`around_no` は両方）。
- 長いレスは今と同じ `truncated: true` と `chars`。`search` は `next_cursor`。

## 検索の hit を読み足す段

- MCP だけが `detail` を渡す（`groupSimilar` と同じ）。REST は渡さないので、答えも読む行も変わらない。`routes/search.test.ts` で確かめる。
- ページを切り、似たレスをまとめた**後で**、1 ページにつき 1 文だけ読む。まとめる鍵は先頭の抜粋なので、切り出してからまとめると同じ文面でも別の hit になる。
- `concise`: 先頭の抜粋に検索語がそろっていない hit だけ、索引と同じ文章（`INDEXED_TEXT`。抜粋と同じ平文で、最大 8,192 文字）を読む。いちばん多くの語が入る所を 280 文字で切り出し、前後を切ったら `…` を付ける。そろっていれば読まない。
- `ids`: 全部の hit の書き手・時刻・文章を読み、語のある所を中心に 80 文字の 1 行にする。
- `semantic` は語を含むとは限らないので、`concise` は文章を読まず先頭のまま、`ids` の 1 行も先頭から取る。キーワードに落ちた答え（`fallback`）は `keyword` と同じに扱う。
- 語の位置は最初に出た所だけを見る。後ろにもっと多くの語が集まる所があっても探さない。

## 確かめられないこと

- 評価用の板に 4,000 文字を超えるレスは無いので、`max_chars` の効果は計測に出ない。PR に書く。
- `context:agents` の local Worker には検索のレート上限（1 分 30 回）が無い。課題ごとの検索の回数を前後で比べ、上限までの余裕を見る。

## 作る順（どれも Red から）

1. `packages/domain`: MCP の既定値（`BOT_SEARCH_LIMIT`、`BOT_READ_LIMIT`、`BOT_READ_MAX_CHARS`）と、1 行にする `lineOf`。`detail` の schema は MCP の入力だけに足す。
2. services/search: `match-excerpt.ts`（純粋関数）。
3. repository に `hitTexts`（書き手・時刻・文章）、service に `detail` の段。
4. MCP: `wire.ts` の `ids` の形、`left_out`、既定値、説明。`search` の説明は 2,000 文字の上限に近いので、先に削る。
5. `bot-2ch-memory`: `recall.ts` に `max_chars` を明示する（branch 名はレスの末尾にある）。skill の手順に `detail: "ids"` を足し、版を上げる。
6. docs（`mcp-tools.md` は生成、`configuration.md`、`development.md`）、`context:eval` に `ids` / `concise` の行。
7. 前後の計測、local Worker での e2e（MCP と REST、まとめ + 小さい `limit` でのページ送り）。

ページ送りの手順は変わらず、`limit` の値だけが変わる。`specs/similar-hits.qnt` と `specs/keyset-paging.qnt` は任意の `limit` について成り立つことを見ているので、spec は足さない。
