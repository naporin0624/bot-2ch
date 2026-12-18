# Phase 1 DOMAIN ストリーム 実装プラン（2026-12-18）

> **For agentic workers:** REQUIRED SUB-SKILL: superpowers:executing-plans（このプランはインラインで実行した）。シグネチャは実装後に合わせ直してある。正本はコード。

**Goal:** `packages/domain` に純粋なオートマトンと判定関数を、`specs/` に対応する Quint spec を置く。APP ストリームの services / RoomDO / `useThreadStream` は、ここで決めた `transition` / `fx` をドライバから呼ぶだけにする。

**Architecture:** 状態を持つものは `State`（判別共用体）・`transition(state, event) => state`・`fx(state) => Effect[]` の 3 部品（`.claude/rules/state-machines.md`）。I/O・時刻・乱数・HMAC は引数で受ける。spec を先に書き、`quint run` で invariant を確かめてから、TS を表テストで TDD し、mutator で差分の mutant を 100% kill する。

**Tech Stack:** TypeScript（tsgo）、vitest 5、neverthrow、zod 4、Quint 0.35（`mise exec -- quint`）、`@mizchi/mutator` 0.5.5。

**Branch:** `phase-1-domain`（`phase-1` の契約 commit `cfd44c2` から）。凍結ファイル（`model.ts` / `errors.ts` / `apps/web/src/server/services/types.ts`）は変えない。

---

## 0. 共通の約束

### 0.1 ドライバと「一度だけ」の effect

`fx(state)` は状態だけから決まるので、同じ状態で 2 回呼ばれると同じ effect を 2 回返す。「一度だけ実行する」effect は、次の 2 つのどちらかで保証する。

| 種類 | 使う所 | 保証の仕方 |
| --- | --- | --- |
| **組み立て直し型**（1 イベント = 1 回の `transition` + `fx`） | `thread-lifecycle.ts`（service がリクエストごとに D1 の行から組み立てる）、`room.ts`（DO が `ctx.storage` から組み立てる）、`attachment-lifecycle.ts` | ドライバは「組み立てる → `transition` を 1 回 → 状態が変わった（参照が違う）ときだけ `fx` を 1 回実行 → 捨てる」。無視する組み合わせは **同じ参照** を返す。参照を比べずに `fx` を毎回実行すると、拒否した書き込みでも `notifyPosted` / `purgeAttachments` がもう一度出る。組み立てる元の D1 の行は repository で zod により parse する（never-default を accept した前提） |
| **常駐型** | `thread-stream.ts`（ブラウザで生き続ける） | effect を出す状態には `requested` の印を持たせる。ドライバは `dispatch(event)` で `state = transition(state, event)`、`effects = fx(state)`、`state = transition(state, { kind: 'issued' })` を同期で行ってから effects を順に実行する。`issued` は `requested` の印を `started` / `inflight` に進め、`discard` を空にする。**`connect` だけは例外**: ドライバが `connect` を実行するときにソケットを作り、戻る前に `dialed{socket}` を dispatch する（どの dial かを状態が覚える） |

Quint ではこの 2 つ目を `drive(world, event)` = transition → fx → issued → effect を環境に反映（connect なら `dialed`）の pure def にし、全体を 1 つの `World` レコードで持つ。ghost（発行した pull の数など）で single-flight を検査する。

### 0.2 書き方

- `switch` は網羅し、`default: { const _exhaustive: never = x; return _exhaustive; }` を inline で書く。state ごと・event 群ごとに関数を分ける（complexity 10 / 50 行の warn を避ける）
- ソケットは型引数 `S`（domain は DOM / Workers の型を持たない）。比べるのは参照（`===`）
- 時刻（`now`）・乱数（`jitter ∈ [0,1)`）・HMAC は引数・event で受ける
- テストは `it.each` の表。`transition` は state × event の全組、`fx` は全 state
- never-default の mutant は、state と event がドライバの中で作られる（公開入力ではない）ことを確かめて理由付きで accept する。何もしない case ラベルの mutant（default も入力をそのまま返す）は等価として accept する

### 0.3 コマンド

```sh
mise trust                        # 新しい worktree で一度
export MISE_EXEC_AUTO_INSTALL=0   # mise が gitleaks を GitHub から取りに行って 403 になるのを止める
mise exec -- quint typecheck specs/<name>.qnt
mise exec -- quint run specs/<name>.qnt --main=<instance> --invariant=<inv> --max-samples 10000 --max-steps <n>
mise exec -- pnpm --filter @bot-2ch/domain exec vitest run src/<file>.test.ts
mise exec -- pnpm exec mutator --since phase-1 --include packages/domain/src/<file>.ts --reporter agent > .mutator/agent.json
mise exec -- pnpm typecheck && mise exec -- pnpm lint && mise exec -- pnpm test
```

---

## Task 1: `specs/thread-numbering.qnt` + `thread-lifecycle.ts`

### Spec

- `const MAX: int`（実装の 1000。instance では 3）、`const CHECK_KEYS: bool`
- vars: `state: Open(n) | Full | Archived(n) | Deleted(n)`、`posts: List[int]`、`postKeys: List[str]`（ghost）、`lastDecision`（ghost）、`requests: Set[{ id, key }]`、`sent`
- actions: `send`、`retry`（採番済みのキーで再送）、`commit`（D1 batch を 1 原子ステップ。`decidePost` で決める）、`archive`、`delete`
- invariants（`safety`）: `gapFree`、`noDuplicates`、`withinCap`、`keyNeverAdvances`、`lastNoMatches`、`fullOnlyAtCap`
- instances: `correct`、`bugNoKeyCheck`（`keyNeverAdvances` が破れる）。witness: `neverFull`、`neverDuplicateReply`、`neverRejectedFull`

### TS（`packages/domain/src/thread-lifecycle.ts`）

```ts
export type ThreadLifecycle =
  | { readonly kind: 'open'; readonly lastNo: number }
  | { readonly kind: 'full' }
  | { readonly kind: 'archived'; readonly lastNo: number }
  | { readonly kind: 'deleted'; readonly lastNo: number; readonly deletedAt: EpochMillis };
export type ThreadEvent = { kind: 'posted' } | { kind: 'archive' } | { kind: 'delete'; at: EpochMillis };
export type ThreadEffect = { kind: 'notifyPosted'; lastNo: number } | { kind: 'notifyDeleted' } | { kind: 'purgeAttachments' };
export type PostDecision = { kind: 'number'; no: PostNo } | { kind: 'duplicate'; no: PostNo };
export const transition: (state: ThreadLifecycle, event: ThreadEvent) => ThreadLifecycle;
export const fx: (state: ThreadLifecycle) => readonly ThreadEffect[];
export const lastNoOf: (state: ThreadLifecycle) => number;
export const fromThread: (thread: Pick<Thread, 'postCount' | 'state'>) => ThreadLifecycle;
export const toThreadState: (state: ThreadLifecycle) => ThreadState;
/** 冪等キーの照合が上限より先（満杯の後の再送も duplicate）。deleted は常に ThreadNotFound。 */
export const decidePost: (threadID: ThreadID, state: ThreadLifecycle, duplicateOf?: PostNo) => Result<PostDecision, ThreadFullError | ThreadArchivedError | ThreadNotFoundError>;
```

| state \ event | posted | archive | delete(at) |
| --- | --- | --- | --- |
| open(n), n+1 < 1000 | open(n+1) | archived(n) | deleted(n, at) |
| open(999) | full | archived(999) | deleted(999, at) |
| full | 同じ参照 | archived(1000) | deleted(1000, at) |
| archived(n) | 同じ参照 | 同じ参照 | deleted(n, at) |
| deleted | 同じ参照 | 同じ参照 | 同じ参照 |

fx: open(n) → `[notifyPosted(n)]`、full → `[notifyPosted(1000)]`、archived → `[]`、deleted → `[notifyDeleted, purgeAttachments]`。

## Task 2: `specs/attachment-lifecycle.qnt` + `attachment-lifecycle.ts`

### Spec

- vars: `att: id -> Pending(expiresAt) | Attached(at) | Swept | Deleted(at)`、`postAtts: post -> Set[id]`、`clock`
- actions: `upload`、`tick`、`attach(post, ids)`（`attachable` = ≤ 4 かつ全部 pending で未期限切れのときだけ。全部か無し）、`sweep(id)`、`delete(id)`
- invariants（`safety`）: `attachedNeverSwept`、`atMostFourPerPost`、`postAttachmentsStayAttached`
- instance `bugSweepIgnoresState`（`attachedNeverSwept` が破れる）。witness: `neverSwept`、`neverAttached`、`neverFourAttached`

### TS

```ts
export type AttachmentLifecycle =
  | { kind: 'pending'; expiresAt: EpochMillis } | { kind: 'attached'; attachedAt: EpochMillis }
  | { kind: 'swept' } | { kind: 'deleted'; deletedAt: EpochMillis };
export type AttachmentEvent = { kind: 'attach'; now } | { kind: 'sweep'; now } | { kind: 'delete'; at };
export type AttachmentEffect = { kind: 'deleteObject' };
export const transition; export const fx;
export const uploaded: (now: EpochMillis, ttlMs?: number) => AttachmentLifecycle;   // 既定 24h
export const fromAttachmentState: (state: AttachmentState) => AttachmentLifecycle;   // 契約の型は部分集合
export const checkAttachable: (ids: readonly AttachmentID[], lookup: (id: AttachmentID) => AttachmentLifecycle | undefined, now: EpochMillis)
  => Result<readonly AttachmentID[], ValidationError | AttachmentNotFoundError | AttachmentExpiredError | AttachmentDeniedError>;
```

表: pending + attach(now < expiresAt) → attached(now)、それ以外の attach → 同じ参照、pending + sweep(now ≥ expiresAt) → swept、早い sweep → 同じ参照、attached + sweep → 同じ参照、pending / attached + delete → deleted、swept / deleted は全 event で同じ参照。fx: swept / deleted → `[deleteObject]`。checkAttachable: 5 件以上・重複は ValidationError（path `attachment_ids`）、無い / swept / deleted は NotFound、attached は Denied(`already-attached`)、期限切れは Expired。最初に失敗した id を返す。

## Task 3: `specs/realtime-catchup.qnt` + `thread-stream.ts` + `room.ts`

### Spec（設計書 §2.3 / §10）

- `var w: World`（1 レコード）: `committed`、`roomLastNo`、`roomSockets`、`closed`（client が閉じたソケット）、`dials`（未解決の dial。いつでも open / fail する）、`signals: Set[(socket, lastNo)]`、`client`、`tabVisible`、`shown`、`nextSock`、`pullMinSnap`、ghost（`pullsIssued` / `pullsAnswered` / `tickedSinceCommit` / `sawLimitCut` / `sawLagging` / `sawLateOpen`）
- actions: `commit`（notify は失敗しうる）、`deliverSignal`（重複・入れ替わり）、`dropSignal`、`halfOpen`、`dialOpens`（閉じた dial も競合で open しうる）、`dialFails`、`socketDrops`、`halfOpenCloses`、`retryFires`、`tick`（表示中だけ）、`hide` / `show`、`online`、`lagRetryFires`、`respond`（`[pullMinSnap, committed]` のスナップショットから LIMIT 件）、`pullFails`
- invariants（`safety`）: `shownIsCommittedPrefix`、`noDuplicateNo`、`singleFlight`、`caughtUpWhenQuiescent`（quiescent = pull idle・表示中・最後の commit の後に tick）、`visibleTabNotHidden`、`noLeakedSocket`、`currentNotClosed`
- instances: `correct`、`bugAdvanceOnEmpty`、`bugIgnoreTickWhileInflight`、`bugLateOpenHides`（最初の版: backoff 中に遅れて開いたソケットが phase を hidden にした → `visibleTabNotHidden` が破れる）
- witness: `neverQuiescentWithPosts`、`neverLimitCut`、`neverLagging`、`neverLateOpen`

### TS: `thread-stream.ts`

```ts
export type Mark = 'requested' | 'started';
export type Dial<S> = { kind: 'requested' } | { kind: 'dialing'; socket: S };
export type StreamPhase<S> =
  | { kind: 'connecting'; attempt: number; dial: Dial<S> }
  | { kind: 'open'; socket: S }
  | { kind: 'backoff'; attempt: number; delayMs: number; timer: Mark }
  | { kind: 'hidden' };
export type StreamPull =
  | { kind: 'idle' }
  | { kind: 'requested'; retries: number }
  | { kind: 'inflight'; afterNo: number; followUp: 'none' | 'needed'; retries: number }
  | { kind: 'lagging'; retries: number; delayMs: number; timer: Mark };
export type StreamState<S> = { phase; lastSeenNo; targetNo; pull; discard: readonly S[] };
export type StreamEvent<S> =
  | { kind: 'dialed'; socket: S } | { kind: 'opened'; socket: S } | { kind: 'dropped'; socket: S; jitter: number } | { kind: 'retry' }
  | { kind: 'signaled'; lastNo: number } | { kind: 'pulled'; lastNo?: number; hasMore: boolean; jitter: number }
  | { kind: 'pullFailed'; jitter: number } | { kind: 'lagRetry' }
  | { kind: 'visible' } | { kind: 'hidden' } | { kind: 'online' } | { kind: 'tick' } | { kind: 'issued' };
export type StreamEffect<S> =
  | { kind: 'closeSocket'; socket: S } | { kind: 'connect' } | { kind: 'scheduleRetry'; delayMs: number }
  | { kind: 'pull'; afterNo: number } | { kind: 'schedulePullRetry'; delayMs: number };
export const RECONNECT_BASE_MS = 500, RECONNECT_CAP_MS = 30_000, PERIODIC_PULL_MS = 45_000;
export const backoffDelay: (attempt: number, jitter: number) => number;   // floor(jitter * min(30 s, 500 ms * 2^attempt))
export const initialStream: <S>(lastSeenNo: number) => StreamState<S>;  // connecting(0, requested), pull idle
export const isVisible; export const transition; export const fx;
```

規則（設計書 §2.3）:

- ドライバの約束: マウント時は `initialStream(lastSeenNo)` のあと `fx` を実行して `issued` を dispatch する。`connect` は同期でソケットを作って `dialed` を dispatch する（生成が throw したら `dialed` の直後に `dropped`）。`dropped` / `pulled` / `pullFailed` には `Math.random()` の jitter を載せる。タイマーは識別しないので、新しい `scheduleRetry` / `schedulePullRetry` の前に古いタイマーを消す。WS のメッセージは zod で parse してから `signaled` にする（never-default を accept した前提）
- 現在のソケット = `open.socket` か `connecting.dial.socket`。`opened` / `dropped` は現在のソケットのものだけが phase を動かす。現在でないソケットが `opened` / `dialed` したら `discard` に積んで閉じ、phase は変えない
- pull の起点: `opened`（subscribe の後）、`visible`（hidden から）、`online` / `tick`（表示中）、`signaled`（lastNo > lastSeenNo）、応答の後に `hasMore` / `followUp` / `lastSeenNo < targetNo`、`lagRetry`。idle / lagging → requested、inflight → `followUp: 'needed'`
- `pulled`: `lastSeenNo = max(lastSeenNo, lastNo)`。空（または古い）で `lastSeenNo < targetNo` なら lagging（`retries + 1`、`backoffDelay(retries, jitter)`。lastSeenNo は進めない）。進んだら retries は 0
- `pullFailed`: inflight → lagging（同じ backoff）
- `hidden`: 現在のソケット / dial を discard、phase → hidden、lagging → idle（inflight は続ける）。`visible`: hidden → connecting(0, requested) + pull。`retry`: backoff → connecting(attempt + 1)。`online`: backoff → connecting(0)

fx: discard → `closeSocket`（先頭）、connecting(requested) → `connect`、backoff(requested) → `scheduleRetry`、pull requested → `pull(afterNo = lastSeenNo)`、lagging(requested) → `schedulePullRetry(delayMs)`。issued: backoff → started、requested → inflight(afterNo = lastSeenNo)、lagging → started、discard → `[]`（connecting は `dialed` が進める）。

### TS: `room.ts`

```ts
export type RoomState<S> =
  | { kind: 'idle'; lastNo: number } | { kind: 'greeting'; lastNo: number; socket: S }
  | { kind: 'broadcasting'; lastNo: number } | { kind: 'closing'; lastNo: number; socket: S; code: number; reason: string };
export type RoomEvent<S> = { kind: 'accept'; socket: S } | { kind: 'message'; socket: S } | { kind: 'closed'; socket: S; code: number; reason: string } | { kind: 'errored'; socket: S } | { kind: 'notify'; lastNo: number };
export type RoomSignal = { type: 'posted'; lastNo: number };
export type RoomEffect<S> = { kind: 'send'; socket: S; signal: RoomSignal } | { kind: 'broadcast'; signal: RoomSignal } | { kind: 'storeLastNo'; lastNo: number } | { kind: 'closeSocket'; socket: S; code: number; reason: string };
export const restoreRoom: (storedLastNo?: number) => RoomState<never>;
export const sendableCloseCode: (code: number) => number;   // 1004-1006 / 1015 / 範囲外 → 1000
```

表: idle + accept → greeting、idle + message → 同じ参照（ping 以外は捨てる）、idle + closed → closing(`sendableCloseCode(code)`, reason)、idle + errored → closing(1011, 'error')、idle + notify(n > lastNo) → broadcasting(n)、idle + notify(n ≤ lastNo) → 同じ参照、それ以外の state は全 event で同じ参照。fx: greeting → lastNo > 0 なら `[send(socket, posted lastNo)]`、broadcasting → `[storeLastNo, broadcast]`、closing → `[closeSocket]`、idle → `[]`。spec では `realtime-catchup.qnt` の commit（notify）と dialOpens（accept の hello）に畳み込んである。板の部屋（`board:{slug}`、alarm でまとめて送る）と `postDeleted` などの他の合図は Phase 2 の realtime ストリームで足す。

## Task 4: 葉のモジュール（各 1 commit）

| ファイル | 公開する関数 | 表テストの軸 |
| --- | --- | --- |
| `limits.ts` | 定数（`MAX_POSTS_PER_THREAD` 1000、`MAX_ATTACHMENTS_PER_POST` 4、`ATTACHMENT_TTL_MS` 24h、`INLINE_BODY_MAX_BYTES` 64 KiB、`EXCERPT_CHARS` 280、`DEFAULT_READ_MAX_CHARS` 20k、`MAX_BASE64_ATTACHMENT_BYTES` 5 MiB、`REQUEST_SLACK_BYTES` 64 KiB、`DEFAULT_LIMITS`）、`utf8ByteLength`、`checkBody(body, maxBytes) → Result<{ bytes, storage: 'inline' \| 'r2' }, BodyTooLargeError>`、`excerptOf`、`parseLimits(vars: LimitVars) → Result<Limits, ValidationError>`、`requestBodyLimit(limits, maxBase64Bytes?)` | 境界（ちょうど / 1 超え）、サロゲートペア、空文字、不正な var |
| `filename.ts` | `normalizeFilename(raw)`、`extensionOf(name) → string \| undefined`、`MAX_FILENAME_BYTES` 255、`FALLBACK_FILENAME` | パス区切り、制御文字、先頭のドット、末尾のドットと空白、NFC、255 バイト（コードポイントを割らない、16 バイトまでの拡張子は残す）、空 → `file` |
| `attachment-kind.ts` | `detectKind({ head, bytes, filename }, { maxImageBytes, maxAttachmentBytes, denylist }) → Result<{ kind: 'image'; mime } \| { kind: 'file'; mime }, AttachmentTooLargeError \| AttachmentDeniedError>`、`DEFAULT_DENYLIST`、`parseDenylist(raw?)` | png / jpeg / gif87a / gif89a / webp / svg（file）/ pdf / 不明、MZ / ELF / Mach-O / universal / `#!`、拡張子（大文字・末尾のドットと空白・制御文字。保存する名前で判定）、image の上限超え → file、file の上限超え |
| `trip.ts` | `parseAuthor(raw) → Result<{ kind: 'plain'; name } \| { kind: 'tripped'; name; secret }, ValidationError>`、`encodeBase64URL`、`formatTrip(digest) → Trip`（先頭 10 文字）、`resolveAuthor(raw, hmac: TripHMAC) → ResultAsync<Author, ValidationError>`、`displayAuthor`、`redactAuthor`、`MAX_AUTHOR_NAME_CHARS` 64 | `#` なし / あり / 空の秘密 / 空の名前、`◆` → `◇`、NFC、RFC 4648 のベクタ |
| `cursor.ts` | `encodeUpdatesCursor(seq)` / `decodeUpdatesCursor(raw) → Result<number, ValidationError>`（`u1_<base36>`）、`encodePageCursor({ at, id })` / `decodePageCursor(raw) → Result<PageKey, ValidationError>`（`p1_<base36>_<id>`） | 往復、壊れた文字列、先頭の 0、安全な整数の範囲 |
| `markdown-policy.ts` | `LINK_REL`、`MAX_RENDER_DEPTH` 8、`MAX_RENDER_CHARS` 20k、`imageURL(url, { origin, imageIDs })`、`linkURL(url, origin)`、`transformURL(url, key, context)`（許可しないものは `''`）、`parseReplyRefs(markdown) → readonly PostNo[]` | `/files/<ULID>` 相対 / 同一 origin / 別 origin / http、image でない添付、`javascript:` / `data:`、http / https / mailto、`>>N` / `＞＞N` |
| `schemas.ts` | ツールごとの入力 schema（`listBoardsInput` … `banPrincipalInput`、snake_case）、id の schema（`boardSlugSchema` ほか）、`parseInput(schema, input) → Result<output, ValidationError>`、`toReadThread(input) → ReadThreadRequest` | 各フィールドの境界、`read_thread` の窓は 1 つだけ、`upload_attachment` は url か base64 のどちらか、base64 の形と上限 |

## Task 5: 仕上げ

1. `mise exec -- pnpm exec mutator --since phase-1 --reporter agent` で survivor 0 を確かめる。等価・到達不能なものだけ `mutator.accepted.json` に理由付きで入れる
2. `pnpm typecheck` / `pnpm lint` / `pnpm test` / `pnpm spec:typecheck`
3. 報告: commit、spec ごとの invariant の結果、mutation の結果、契約への要望（下）

## 契約への要望（integrator へ）

- `AttachmentState` に swept / deleted が無い。オートマトンは `attachment-lifecycle.ts` の独自の型で持つ
- `archived` に入る操作が §8.1 に無い。`archive` event は用意したが、呼ぶ tool / cron は未定
- トリップの長さ: 設計書 §8.3 は 10 文字、`packages-domain.md` の例は 8 文字。設計書に合わせた
- 設計書に無い上限を決めた: base64 5 MiB、名前 64 文字、タイトル 120、説明 1000、理由 500、検索 200、冪等キー 128（印字可能 ASCII）、cursor 256、`max_chars` / `length` 200k、`limit` / `tail` 100、描画の深さ 8
