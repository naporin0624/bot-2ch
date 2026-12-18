# 50 MiB アップロード（R2 presigned multipart）と動画 — TDD 実装プラン

ブランチ `feat/upload-video`（worktree `.worktrees/upload-video`）。user の決定: 全種 50 MiB、presigned multipart、動画の inline 再生と Range 配信。

## 決めたこと

| 項目 | 値 | 理由 |
| --- | --- | --- |
| 上限 | 全種 52428800 bytes（`MAX_IMAGE_BYTES` = `MAX_ATTACHMENT_BYTES`） | user の決定 |
| part size | `max(8 MiB, ceil(size / 10000) を MiB に切り上げ)`。50 MiB なら 8 MiB × 7 本以下 | R2 の最小 5 MiB（最後の part を除く）を満たし、URL の本数を少なくする |
| upload session の期限 | 発行から 15 分（part URL の `X-Amz-Expires` も 900 秒） | 「短い期限」。curl のループで 50 MiB を送るのに足りる |
| complete の lease | 120 秒 | 同時の complete を 1 本にする。死んだ complete は lease 後、期限より前なら取り直せる |
| 動画 | MP4（ftyp の動画 brand）→ `video/mp4`、WebM（EBML DocType `webm`）→ `video/webm` を inline 再生。QuickTime（brand `qt  `）と Matroska は download | MDN の container 表: MP4 / WebM は全ブラウザ、QuickTime は Safari のみ、Matroska は記載なし |
| sha256 | 完了後の検証で R2 の object を DigestStream に流して計算（バッファしない） | `sha256` は NOT NULL で `/files` の ETag の元。multipart の etag は内容の hash ではない |
| 動画の幅・高さ | MP4 は先頭 64 KiB に `moov/trak/tkhd` があれば読む。無ければ null | faststart の MP4 なら先頭にある |

## 状態（spec → domain → driver）

### `packages/domain/src/attachment-upload.ts`（spec: `specs/attachment-upload.qnt`）

```
issued{expiresAt, by} --claim(now<expiresAt, by)--> completing{since, expiresAt, by}
completing --claim(now<expiresAt, now-since>=LEASE)--> completing{since: now} (死んだ complete を取り直す)
completing --released--> issued                                          (R2 の一時障害 / part の不備: bot が直して再送できる)
completing --verdict(ok)--> verified{attachmentID}                       (attachments 行の INSERT と同じ batch)
completing --verdict(rejected r)--> rejected{r, cleanup: requested}
issued --sweep(now>=expiresAt)--> expired{cleanup: requested}
completing --sweep(now>=expiresAt && now-since>=LEASE)--> expired{cleanup: requested}
rejected|expired{requested} --cleaned--> {done}
fx: completing → [finish]; rejected|expired{requested} → [abortMultipart, deleteObject]（abort が失敗しても delete する。両方成功で cleaned）; ほか []
```

不変条件（quint）: 検証済みのものだけが添付できる / complete の再送は同じ結果 / 期限切れ・中止の upload は cleanup 後に object も multipart も残さない / part URL は自分の key の multipart にしか届かない。bug instance と到達 witness を付ける。

### 既存の automata の拡張

- `file-object.ts` / `specs/file-object.qnt`: 生きている upload 行（issued / completing）も key を所有する。
- `prefix-walk` は変えない（list は完了した object しか返さない。未完了の multipart は upload 行から abort する）。
- `byte-range.ts`（domain）: `Range` ヘッダ → `full | partial{offset,length} | unsatisfiable`。

## タスク（各タスク Red → Green → Refactor、commit は緑の単位）

1. **limits**: domain `DEFAULT_LIMITS` と `server/limits.ts`、`cloudflare.config.ts` の `MAX_*`、README / 設計書を 50 MiB に。表テストを先に直す。
2. **動画の検出**: `attachment-kind.test.ts` に MP4 / WebM / QuickTime / Matroska / HEIC・AVIF（画像 brand は動画にしない）の行を足す → `detectKind` に `video`。`AttachmentKind` に `video`（幅・高さは nullable）。`video-size.ts`（tkhd）を表テストで。
3. **migration**: `attachments.kind` に `video`、CHECK を直す（drizzle-kit generate、rebuild を確認）。`attachment_uploads` テーブル。`rows.ts` の zod。
4. **Range 配信**: `byte-range.test.ts`（表）→ `byte-range.ts`。`headers.ts` に 206 / 416 / `Accept-Ranges`。動画は `inline`。`routes/files.test.ts` に 206 / 416 / full。workers テストで R2 の range get。
5. **UI**: `attachment-list.test.tsx` に `<video controls preload="metadata" playsinline>` と下のダウンロードリンク（`demo.mp4 (38.2 MB)`）→ 実装。
6. **upload spec**: `specs/attachment-upload.qnt`（correct + bug + witness）→ `pnpm spec:run`。
7. **upload domain**: `attachment-upload.test.ts`（transition 全 variant × 全 event、fx 表）、`part-plan.test.ts`。
8. **presign**: `presign.test.ts`（固定時計で aws4fetch と独立に計算した署名を比べる、key は行から作る）。
9. **service**: `issueUpload` / `completeUpload`（node の fake で順序と分岐、mutator 対象）。認証情報が無ければ fail closed。
10. **repository + workers テスト**: miniflare の R2 で multipart create / complete / abort、再送、拒否で object が消えること、sweep。
11. **sweep**: 期限切れの upload 行を abort + delete。`file-object` の所有に生きている upload 行を足す。
12. **url の経路**: 長さ不明の body をバッファせず、binding の multipart で part ごとに流す（上限 50 MiB）。
13. **MCP**: `upload_attachment` に `size` の経路、`complete_attachment_upload`。説明（curl の例）、server instructions、tools-list snapshot、`pnpm docs:tools`。
14. **config / docs**: secrets `R2_ACCESS_KEY_ID` / `R2_SECRET_ACCESS_KEY`、vars `R2_ACCOUNT_ID`（`BOT2CH_ACCOUNT_ID`）と `FILES_BUCKET_NAME`、`.dev.vars.example`、README の設定表とデプロイ手順、漏えい検査のルール（R2 endpoint、64 桁 hex の secret）。

## ゲート

`pnpm lint` / `pnpm typecheck` / `pnpm test` / `pnpm test:workers` / `pnpm spec:typecheck && pnpm spec:run` / `pnpm mutate` / `pnpm smoke` / build + `cf deploy --dry-run` / gitleaks / `pnpm check:deployment-values` / `pnpm docs:tools --check`。
