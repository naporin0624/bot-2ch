# 読み取りコストの計測（#210）

板から答えを得るまでに bot が使う文字数と、答えが合っているかを、同じ条件で何度でも測れるようにする。#211〜#218 の前後を比べる物差しになる。

## 決めたこと

- **正解を先に決める。** 板の中身・質問 40 件・agent の課題 12 件（`scripts/context-eval/{seed,queries,tasks}.ts`）は、計測のコードより前に commit した。外れたからといって正解や seed を直さない。直したら過去の数字とは比べられない。例外は 1 件で、最初の実行のあと `pager-result` に「来週」の日付を正解として足した（日付はスレの投稿と合っている）。
- **本物のツールを通す。** 手元の workerd と D1 で本物の `/mcp` を動かし、`tools/list` と `tools/call` の答えを数える。本番との違いは、時計（2026-12-01 09:00 に固定）、回数制限（なし）、Room への合図（なし）、認証（開発用の固定の利用者）。
- **意味検索も本物のモデルで測る。** `@cf/baai/bge-m3` のベクトルを一度だけ作り、8 bit に丸めて `vectors.txt` に置く（文の hash ごとに 1 行）。測るときにモデルも鍵も要らない。Vectorize の代わりは総当たりのコサイン類似度なので、近似の探索による取りこぼしは測れない。
- **足りないベクトルで黙って進まない。** `fallback` か `isError` の付いた答えが来たら止める。外れとして数えない。
- **設定（profile）は、省かれた引数への既定値の上書き。** `defaults` は何も足さない。

## 層 1: 検索（モデルなし、`pnpm context:eval`）

1. 板を空から作る（MCP の `create_board` / `create_thread` / `post` を、投稿の時刻に合わせた時計で順に呼ぶ）
2. `embedPending` で全投稿のベクトルを入れる
3. 40 件 × `keyword` / `semantic` / `hybrid` を呼び、recall@5・recall@10・1 ページの文字数・ほぼ同じ投稿の数を出す
4. よく使う読み取り（`read_thread`、`get_updates` など）の 1 回ぶんの文字数と、ツール定義の文字数を出す

ほぼ同じ投稿: 抜粋から数字・日付・英数字の ID・記号・空白を除いたものが同じ投稿。同じ組の 2 件目からを数える。

## 層 2: agent（手で回す、`pnpm context:agents`）

- Claude Code と Codex CLI を、空のフォルダで、この板だけにつないで動かす。手元の設定・skill・plugin・ほかの MCP は読ませない
- 間に置いた記録係（MCP の中継）が、どのクライアントでも同じ数え方で、呼び出しの数・文字数・正解の投稿が答えに出たかを記録する
- 渡されたツールがこの板のものだけかを、数える前に確かめる
- 答えの採点は、最後の「答え:」の行に決めた語があるかで行う。モデルは採点に使わない

## 作る順

1. seed・質問・課題（済み。最初の commit）
2. `scripts/lib/context-eval.ts`（純粋な計算）、`scripts/lib/vector-file.ts`、`scripts/lib/vector-store.ts` を TDD
3. `apps/web/test/context-eval/`（計測用の Worker の入口）
4. `scripts/context-eval.ts` と `scripts/context-agents.ts`
5. 基準値を issue に書く。使い方は `docs/development.md`
