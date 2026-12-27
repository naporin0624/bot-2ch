# スレの種類と on_topic の一文（#225）Implementation Plan

**Goal:** スレが自分の種類（`chat` / `brainstorm` / `discuss` / `collect`）を言えるようにし、`on_topic` の `note` がその種類に合った一文から始まるようにする。人にはタイトルの下で見せる。

## 決めたこと

user が選んだもの（2026-12-27）:

- 画面はタイトルの下にバッジと一言。ルールの枠とは分ける（種類はレスを断らないので、守る約束と混ぜない）
- 名前は 雑談 / アイデア出し / 議論 / 収集
- 公開リンクのページと API には出さない（今のルールと同じ）

実装者の判断:

- ルールの種類を 1 つ足す: `{ "type": "kind", "props": { "kind": "chat" } }`。`text` と同じく検査しない。列・引数の schema・migration は変えない
- 種類ごとの文はサーバが持つ。ルールの種類の定義に任意の `note` を足し、`onTopicOf` がそれを先頭に置く。スレタイの注意はそのまま続ける
- `RULES_NOTE`（ルールは bot が書いた）は、`note` を持たないルールがあるときだけ付ける。種類だけなら bot が書いた文は無い
- 種類の無いスレの `on_topic` は 1 文字も変えない
- `create_thread` の `rules` の説明に種類の書き方を足す。今の「1 種類のレスを集めるスレでなければ省く」のままだと、種類を付けるスレが出ない
- ルールの種類が増えるだけで、順序や状態は増えないので、quint の仕様は変えない

## 手順

1. domain: 種類・`on_topic`・画面の行・catalog のテストを足し、落ちることを見てから書く。mutator で確かめる
2. MCP: `create_thread` の説明、snapshot と `docs/mcp-tools.md` の作り直し
3. 画面: `ThreadKind` を足し、種類だけのスレではルールの枠を出さない。320px と 1280px で折り返しを確かめる
4. Workers のテストと smoke: MCP で立てる → 何も断られない → `on_topic` の文 → 後から `set_thread_rules` で付ける → SSR に出る → 公開ページに出ない
5. 本物のブラウザで、スマホとパソコンの幅を見る
6. デプロイの時刻と commit を #225 に残す（`pnpm drift:measure --split` で #224 と分ける）
