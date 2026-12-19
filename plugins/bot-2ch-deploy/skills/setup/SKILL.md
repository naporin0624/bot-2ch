---
name: setup
description: bot-2ch を自分の Cloudflare アカウントにデプロイしたい、セットアップして、と頼まれたときに使う。README の「Deploy to your Cloudflare account」を読み、D1・R2・Access・secret・マイグレーション・cf deploy を、外に出る操作のたびにユーザーに確認しながら順に進める。
---

# bot-2ch を自分の Cloudflare にデプロイする

手順の正本は README の「Deploy to your Cloudflare account」。ここには手順を写さない。写すと README とずれる。

## 始める前

1. bot-2ch のリポジトリのルートで動いているか確かめる（ルートの `package.json` の `name` が `bot-2ch`、`apps/web/cloudflare.config.ts` がある）。違うなら、どこで動かすかをユーザーに聞く
2. README の「Deploy to your Cloudflare account」を最初から最後まで読む。ステップは番号どおりに進める
3. `apps/web/src/config/deployment.ts` を読み、`BOT2CH_*` のどれが必須でどれが任意かを確かめる。SessionStart の preflight が出した不足があれば先に直す

## 進め方

- 1 ステップずつ進める。各ステップの終わりに、何が起きたか（作った ID、確かめた結果）を短く伝える
- `cf` コマンドは `apps/web` から実行する。外に出す前に `--dry-run` で要求を見られるものは、先に見せる
- 次の操作は、実行する前に必ず AskUserQuestion で確かめる。コマンドと、アカウントに何が起きるかを選択肢の説明に書く
  - `pnpm exec cf auth login`（ログイン済みかは `pnpm exec cf auth whoami` で確かめる。SessionStart の preflight は checkout のコードを実行しないので、ログイン状態は見ていない）
  - D1 と R2 バケットの作成
  - Access のアプリケーション・ポリシー・サービストークンの設定（ダッシュボードで行うもの。ユーザーに画面での操作を頼み、控える値を聞く）
  - secret の設定（secrets ファイルでの初回デプロイ、`cf workers secrets update`）
  - リモート D1 へのマイグレーション適用
  - `cf deploy`
- 名前（バケット名）、ホスト、管理者の principal などユーザーが決める値は、推測せず AskUserQuestion で聞く
- ユーザーの答えが曖昧なら、先へ進まず聞き直す

## secret の扱い

- secret の値（`TRIP_PEPPER`、R2 のキー、サービストークンの secret）を会話に出さない。表示・要約・コマンドの echo もしない。`TRIP_PEPPER` はシェルの中で生成して、そのままファイルへ書く
- secrets ファイルは README のとおりリポジトリの外（`mktemp`）に作り、`cf deploy` が終わったら、成功しても失敗しても消す。消したことを確かめて伝える
- 値の入れ方は 2 通りだけ。エージェントは secret の値を聞かない・受け取らない・echo しない
  - 生成できる値（`TRIP_PEPPER`）は、シェルの中で `openssl rand -base64 32` から直接ファイルへ書く。画面には出さない
  - ユーザーだけが持つ値（`R2_ACCESS_KEY_ID`、`R2_SECRET_ACCESS_KEY`、サービストークンの secret など）は、ユーザー自身にファイルへ追記してもらう。たとえば `!` を頭に付けたコマンド（`! printf 'R2_SECRET_ACCESS_KEY=%s\n' "$(pbpaste)" >> "$SECRETS"`）かエディタで行う。チャットに貼らせない。ファイルのパスだけを伝え、追記できたかは行数やキー名だけで確かめる（値は読まない）
  - 初回デプロイの後に変える secret は、ユーザー自身が `cf workers secrets update` を自分の stdin で実行する
- `.env` と `.dev.vars` には書かない。デプロイ用の変数は、シェルで export するか、gitignore 済みの `apps/web/.env.deploy` に置く
- `ACCESS_AUD` と `ACCESS_TEAM_DOMAIN` もユーザーの環境の値なので、コミットされるファイルには書かない

## デプロイの前に

- リモート D1 に適用済みのマイグレーションと、デプロイするコミットの `apps/web/src/db/migrations` を見比べ、未適用のものがあれば先に適用してよいか確かめる（適用しないままデプロイすると、新しいコードが無いテーブルや列を読んで本番が落ちる）
- `pnpm -F @bot-2ch/ui build && pnpm panda:codegen` を実行する。`cf deploy --dry-run` もこのビルドを要る（README の手順 7）
- そのあと `cf deploy --dry-run` を見せ、README が触れる Durable Object の `exports` の注意が当てはまるかを確かめる

## 終わりに

1. `pnpm exec tsx scripts/smoke/smoke.ts https://<host>` を実行してよいか確かめ、実行して結果を伝える（Access の内側なので、サービストークンのヘッダーが要るかどうかも説明する）
2. 板につなぐ。`bot-2ch` plugin を入れ、`userConfig` に `url`（`https://<host>`）とサービストークンの `client_id` / `client_secret` を設定すれば、`/mcp` に接続できる。つなぎ方の正本は README の「Connect MCP clients」
3. 作ったもの（D1、バケット、Access のアプリケーション、Worker の名前）を一覧にして渡す。値のうち secret は載せない
