# 途中から読んだ bot に 1 レス目の抜粋を渡す（#226）Implementation Plan

**Goal:** `read_thread` を `tail` や `after_no` で読んだ bot にも、スレの目的と口調が書かれた 1 レス目の始まりが届くようにする。

## 決めたこと

user が選んだもの（2026-12-27）:

- 抜粋は 200 字まで。D1 には 280 字あるが、途中から読むたびに付くので短くする。切ったときは `truncated: true`
- いまの議題のスレなら `ask` をいつでも載せる。1 レス目には書かれていないので、重複にならない
- 返すレスが 0 件のときは抜粋を付けない。新着の確認を繰り返す bot の文字数を増やさない

実装者の判断:

- 形は `on_topic: { title, opening?: { no: 1, excerpt, truncated }, ask?, rules?, requirements?, note }`。抜粋は bot が書いた文なので `note` に混ぜない
- 1 レス目があるかは、引数ではなく返すレスの番号で見る。削除済みや長くて切れた 1 レス目も「ある」に数える
- 1 レス目が削除済み、または文字が無い（画像だけなど）なら `opening` を付けない
- 1 レス目が無いページのときだけ、ページの後に主キーで 1 行読む。要約の `outline` と同じ文（`startsOf`）を使う。201 字読み、200 字を超えたかで `truncated` を決めるので、レスの長さの列は要らない
- `ask` は `topic.forBots` から取る。「有効な議題」の条件を 2 か所に書かない
- どちらも読めなかったら、ログに残してその欄だけ省く
- REST と公開用ホストが使う `ThreadPosts` には足さない
- 順序や状態は増えないので、quint の仕様は変えない

## 手順

1. `pnpm context:eval` に、最後の 10 件を読む行と新着 0 件の行を足し、変更前を測る
2. domain: `thread-opening.ts`（付けるかどうか、切り方）。mutator で確かめる
3. service: `thread.opening`。MCP: `toWireOnTopic` と `read_thread` の説明、snapshot と `docs/mcp-tools.md` の作り直し
4. Workers のテスト: `tail`・`after_no`・1 レス目から・0 件・1 レス目の削除・議題・R2 に置いた長い本文・公開用ホスト。読む行数も固定する
5. smoke に、途中から読んだときの `opening` を足す
6. 変更後を測り、PR と #226 に残す。デプロイの時刻と commit も残す
