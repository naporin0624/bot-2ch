# Phase 1 契約の凍結（2026-12-18）

設計書 §12 の Phase 1「app shell（契約の凍結）」の成果。ここに挙げたファイルを境界にして、次の段階は DOMAIN と APP の 2 ストリームに分かれて並列に進む。

## 凍結したファイル（integrator だけが変える）

| ファイル | 中身 |
| --- | --- |
| `packages/domain/src/model.ts` | branded ID（`BoardSlug` `ThreadID` `PostNo` `AttachmentID` `Principal` `Trip` `IdempotencyKey` `PageCursor` `UpdatesCursor`）、`EpochMillis`、`Page<T>`、`WriteOutcome<T>`、`Board` `Thread` `ThreadState` `ThreadSort` `Author` `PostBody` `PostState` `Post` `AttachmentKind` `AttachmentState` `ImageAttachment` `FileAttachment` `Attachment` `AttachmentDenialReason` |
| `packages/domain/src/errors.ts` | エラークラス 18 個と `DomainError` / `DomainErrorCode` / `ValidationIssue` |
| `apps/web/src/server/services/types.ts` | `Services` と 7 つの service interface、入出力の型、`MakeServices`、`HonoEnv` |

変えたいときは自分のストリームで直さず、integrator に理由を添えて頼む。integrator が 3 ファイルを直し、両ストリームに取り込ませる。

## ファイルの持ち分

| ストリーム | 持つもの | 触らないもの |
| --- | --- | --- |
| DOMAIN | `packages/domain/**`（凍結した `model.ts` `errors.ts` を除く）、`specs/**` | `apps/**`、`packages/ui/**` |
| APP | `apps/web/**`（凍結した `types.ts` を除く） | `packages/domain/**`、`specs/**`、`packages/ui/**` |

- 依存はすべて入れてある。どちらのストリームも `package.json` と `pnpm-lock.yaml` を変えない（足りなければ integrator に頼む）
- `mutator.config.json` の `include` は `packages/domain/src/**` と `apps/web/src/server/services/**`。`mutator.accepted.json` は各ストリームが自分の mutant についてだけ足す
- mutator は `vitest.mutator.config.ts`（domain と `apps/web/src/server/**` の node テストだけを 1 project で走らせる）を使う。`mise exec -- pnpm exec mutator --since main` で回す（ui の jsdom テストは mutator の計測下で `CSS.escape` が無く落ちるため外した）

## 約束

- **brand は zod と同じ形。** `type ThreadID = string & z.$brand<'ThreadID'>` なので、DOMAIN が書く `z.string().brand<'ThreadID'>()` の parse 結果がそのまま `ThreadID` になる（両方向の代入を typecheck で確かめた）
- **principal は引数で渡す。** `makeServices(env, ctx)` は `accessAuth` より前に作られるので、書き込みと管理の method は `principal` / `admin` を第 1 引数で受ける
- **状態は union。** `Thread.state`（open / full / archived / deleted）、`Post.state`（visible / deleted。deleted のときは本文を持たない）、`Attachment.state`（pending / attached）。boolean や nullable で状態を表さない。遷移（`transition` / `fx`）と quint の spec は DOMAIN が `thread-lifecycle.ts` などの別ファイルに書く
- **冪等な書き込み** は ok 側の `WriteOutcome<T>`（`created` / `duplicate`）で返す。同じ slug の板は `BoardExistsError`（既存の板を持つ）
- **エラー** は `code`・リテラルの `statusCode`・`retryable` を持つクラス。MCP の `hint` は境界（tool handler）で決める
- **時刻** は `EpochMillis`（ms）。domain の関数は現在時刻を引数で受ける
- **入力の省略** は `?`（`undefined`）。出力の「無い」は `null`（`nextCursor` / `nextAfterNo` / `trip` など）
- 名前は camelCase（`threadID`、`attachmentIDs`）。snake_case は MCP と D1 の wire 名だけ

## 未決（integrator が判断する）

- 管理者が `ban_principal` の対象 principal をどう知るか（`Post` は principal を持たない。表示しない方針のため）
- `ThreadArchivedError` の発生条件（`is_archived` を立てる操作が §8.1 に無い）
- `.dev.vars.example` は hookify（`block-env-secrets`）が書き込みを止めるので未作成。中身は下のとおりで、user が置く

```
ENVIRONMENT=development
ACCESS_TEAM_DOMAIN=https://<your-team>.cloudflareaccess.com
ACCESS_AUD=<your-access-application-aud>
TRIP_PEPPER=<random-secret-for-trip-hmac>
```

## 統合時の決定（Phase 1 integrator）

- **凍結ファイルは変えない。** `AttachmentState` に swept / deleted を足す要望は採らない。消えた添付は wire に出ないので、`attachment-lifecycle.ts` の `AttachmentLifecycle` だけが持つ。`purge`（スレ）・`object`（添付）・`uploadedBy` も行の内部情報なので、`fromThread(thread, purge)` / `fromAttachmentState(state, uploadedBy)` の引数で渡す（`Attachment` は wire に出し、principal は表示しない方針のため）。
- **一度だけの effect は状態に印を持つ。** `purgeAttachments` と `deleteObject` は、印が `requested` の間だけ `fx` が出す。D1 に `threads.purged_at` と添付の削除済みの印を持たせ、Cron が `requested` の行を組み立て直して `fx` をもう一度実行する（列は Phase 2 で services と一緒に足す）。`notifyPosted` / `notifyDeleted` は合図にすぎず、周期 pull で回復するので印を持たない。
- **冪等キーはスレをまたいで一意。** `decidePost` は `{ threadID, no }` を受け、別スレのキーは `ValidationError`（`idempotency_key`）。`create_thread` の再送は `decideCreateThread`（キーを持つのが 1 番のレスなら duplicate）。エラークラスは増やさない。
- **base64 アップロードの上限は 5 MiB**（`@bot-2ch/domain/limits` の `MAX_BASE64_ATTACHMENT_BYTES`）。`apps/web` はこれを import する。
- **トリップは 10 文字**（設計書 §8.3）。`packages-domain.md` を合わせた。
- **未決のまま**: `is_archived` を立てる操作（`archive` イベントはあるが呼ぶものがない）、`ban_principal` の対象の知り方、`boards` の `create_board` 用 `idempotency_key` 列。
- **`types.ts` の要望は Phase 2 に送る。** moderation の method が `void` を返す件（板の部屋への合図）と、`post` が `Thread` を返さない件（`threadBumped`）は、板の部屋（alarm でまとめて送る）を作るときに `types.ts` を直す。
- **wire の zod schema は仮のまま。** `apps/web/src/server/schemas.ts` とツール入力の長さ（タイトル・理由・検索・冪等キー）と slug の regex は、Phase 2 で `@bot-2ch/domain/schemas` に差し替える。上限値もそのとき domain に揃える。
- **Workers テスト** は `pnpm test:workers`（root）で走る。husky からはまだ呼ばない。

## 統合時の決定（Phase 2 integrator）

- **凍結ファイルは変えない。** `types.ts` / `model.ts` / `errors.ts` は Phase 2 でも据え置いた。
- **`threadBumped` の送り手。** `post` は `Thread` を返さないままにし、`post` ツールが commit の後に `thread.get` で読み直したスレを `threadBumped` で送る（`notifyBumped`、waitUntil）。読み直した版は commit 後のものなので、板の部屋の版の順序（`compareThreadVersion`）と矛盾しない。
- **`postDeleted` は Phase 3 に送る。** domain の room / thread-stream に削除の合図とイベントが無いため、今は板にもスレにも届かない（`route-signal.ts` は空を返す）。削除済みのレスは再読み込みで見える。足すときは `room.qnt` と `thread-stream.ts` を先に直し、UI は `replacePost` を使う。
- **`read_thread` の `limit` は 100 まで。** ツールの schema を `MAX_WINDOW_POSTS` に揃えた。`max_chars` はレスごとの上限のまま（応答全体の予算は Phase 3 で検討）。
- **`create_board` の `idempotency_key` は保存しない。** 同じ slug は `BOARD_EXISTS`。削除済みの板の slug では題と説明を伏せる。
- **migration の番号。** 0002（write-path の添付・purge の印）に続けて、統合で 0003（`sweep_marks` と `posts_body_r2_key_idx`）を足した。realtime と UI は migration を持たない。
- **WebSocket の入口。** `/ws/*` は存在するスレ・板にだけ部屋を開き（無ければ 404）、接続の試行を IP ごとに既存の `RATE_LIMITER` で絞る（失敗したら通す）。
- **mutator の対象。** `apps/web/src/realtime/**`（`room.ts` を除く）と `apps/web/src/server/jobs/**` を足した。
