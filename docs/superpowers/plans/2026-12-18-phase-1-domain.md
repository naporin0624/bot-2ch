# Phase 1 DOMAIN ストリーム 実装プラン（2026-12-18）

> **For agentic workers:** REQUIRED SUB-SKILL: superpowers:executing-plans（このプランはインラインで実行する）。

**Goal:** `packages/domain` に純粋なオートマトンと判定関数を、`specs/` に対応する Quint spec を置く。APP ストリームの services / RoomDO / `useThreadStream` は、ここで決めた `transition` / `fx` をドライバから呼ぶだけにする。

**Architecture:** 状態を持つものは `State`（判別共用体）・`transition(state, event) => state`・`fx(state) => Effect[]` の 3 部品（`.claude/rules/state-machines.md`）。I/O・時刻・乱数・HMAC は引数で受ける。spec を先に書き、`quint run` で invariant を確かめてから、TS を表テストで TDD し、mutator で差分の mutant を 100% kill する。

**Tech Stack:** TypeScript（tsgo）、vitest 5、neverthrow、zod 4、Quint 0.35（`mise exec -- quint`）、`@mizchi/mutator` 0.5.5。

**Branch:** `phase-1-domain`（`phase-1` の契約 commit `cfd44c2` から）。凍結ファイル（`model.ts` / `errors.ts` / `apps/web/src/server/services/types.ts`）は変えない。足りない点は報告に書く。

---

## 0. 共通の約束

### 0.1 ドライバと「一度だけ」の effect

`fx(state)` は状態だけから決まるので、同じ状態で 2 回呼ばれると同じ effect を 2 回返す。「一度だけ実行する」effect は、次の 2 つのどちらかで保証する。

| 種類 | 使う所 | 保証の仕方 |
| --- | --- | --- |
| **組み立て直し型**（1 イベント = 1 回の `transition` + `fx`） | `thread-lifecycle.ts`（service がリクエストごとに D1 から組み立てる）、`room.ts`（DO が `ctx.storage` と `ctx.getWebSockets()` から組み立てる）、`attachment-lifecycle.ts` | ドライバは「組み立てる → `transition` を 1 回 → 状態が変わった（参照が違う）ときだけ `fx` を 1 回実行 → 捨てる」。無視する組み合わせは **同じ参照** を返す |
| **常駐型** | `thread-stream.ts`（ブラウザで生き続ける） | effect を出す状態には `requested` の印を持たせる。ドライバは `dispatch(event)` で `state = transition(state, event)`、`effects = fx(state)`、`state = transition(state, { kind: 'issued' })` を同期で行ってから effects を実行する。`issued` は `requested` の印をすべて実行中（`dialing` / `inflight` / `armed`）に進めるので、次のイベントで同じ effect は出ない |

Quint ではこの 2 つ目を「ドライバの 1 ステップ = transition → fx を ghost に記録 → issued」の 1 action として書き、ghost（発行した pull の数など）で single-flight を検査する。

### 0.2 書き方

- `switch (state.kind)` の各 arm から、state ごとの関数（`onOpen(state, event)` など）に分ける。各関数は `switch (event.kind)` で全 event を網羅し、`default: { const _exhaustive: never = event; return _exhaustive; }` を inline で書く（complexity 10 / 50 行の warn を避ける）
- ソケットは型引数 `S` にする（domain は DOM / Workers の型を持たない）。比べるのは参照（`===`）
- 時刻（`now`）・乱数（`jitter ∈ [0,1)`）・HMAC は引数・event で受ける
- テストは `it.each` の表。`transition` は state × event の全組、`fx` は全 state

### 0.3 コマンド

```sh
export MISE_EXEC_AUTO_INSTALL=0   # mise が gitleaks を GitHub から取りに行って 403 になるのを止める
mise exec -- quint typecheck specs/<name>.qnt
mise exec -- quint run specs/<name>.qnt --main=<instance> --invariant=<inv> --max-samples 10000 --max-steps <n>
mise exec -- pnpm --filter @bot-2ch/domain exec vitest run src/<file>.test.ts
mise exec -- pnpm exec mutator --since phase-1 --include 'packages/domain/src/<file>.ts' --reporter agent > .mutator/agent.json
mise exec -- pnpm typecheck && mise exec -- pnpm lint && mise exec -- pnpm test
```

---

## Task 1: `specs/thread-numbering.qnt` + `thread-lifecycle.ts`

### Spec

- `const MAX: int`（実装の 1000。ランダム探索で上限に届くよう instance では 3）、`const CHECK_KEYS: bool`
- vars: `state: Open | Full | Archived | Deleted`、`posts: List[int]`（採番した no の列）、`keyed: str -> int`（冪等キー → no）、`requests: Set[Request]`（並行に飛んでいる書き込み。`{ id, key: Some(k) | None }`）
- actions（transition の case と 1 対 1）: `send(key)`（要求が飛ぶ）、`retry(key)`（同じキーで再送）、`commit(req)`（D1 batch を 1 原子ステップ: 冪等キーが既にあれば duplicate、open でなければ拒否、そうでなければ `post_count + 1`）、`archive`、`delete`
- invariants: `gapFree`（posts = 1..n）、`noDuplicates`、`withinCap`（n ≤ MAX）、`keyNeverAdvances`（同じキーの no は 1 つ）、`fullIffCap`（Full ⇔ n = MAX、ただし archived / deleted を除く）
- instances: `correct`（全部成り立つ）、`bugNoKeyCheck`（`CHECK_KEYS = false` → `keyNeverAdvances` が破れる）
- witness（破れて正しい）: `neverFull`、`neverDuplicateReply`

### TS（`packages/domain/src/thread-lifecycle.ts`）

```ts
export type ThreadLifecycle =
  | { readonly kind: 'open'; readonly lastNo: number }
  | { readonly kind: 'full' }
  | { readonly kind: 'archived'; readonly lastNo: number }
  | { readonly kind: 'deleted'; readonly lastNo: number; readonly deletedAt: EpochMillis };
export type ThreadEvent = { readonly kind: 'posted' } | { readonly kind: 'archive' } | { readonly kind: 'delete'; readonly at: EpochMillis };
export type ThreadEffect =
  | { readonly kind: 'notifyPosted'; readonly lastNo: number }
  | { readonly kind: 'notifyDeleted' }
  | { readonly kind: 'purgeAttachments' };
export const transition: (state: ThreadLifecycle, event: ThreadEvent) => ThreadLifecycle;
export const fx: (state: ThreadLifecycle) => readonly ThreadEffect[];
export const fromThread: (thread: Pick<Thread, 'postCount' | 'state'>) => ThreadLifecycle;
export const toThreadState: (state: ThreadLifecycle) => ThreadState;
export const lastNoOf: (state: ThreadLifecycle) => number;
export type PostDecision = { readonly kind: 'number'; readonly no: PostNo } | { readonly kind: 'duplicate'; readonly no: PostNo };
/** 冪等キーの照合を先に行う（満杯になった後の再送も duplicate を返す）。 */
export const decidePost: (threadID: ThreadID, state: ThreadLifecycle, duplicateOf: PostNo | null) => Result<PostDecision, ThreadFullError | ThreadArchivedError | ThreadNotFoundError>;
```

表（transition）:

| state \ event | posted | archive | delete(at) |
| --- | --- | --- | --- |
| open(n), n+1 < MAX | open(n+1) | archived(n) | deleted(n, at) |
| open(MAX-1) | full | archived | deleted |
| full | 同じ参照 | archived(MAX) | deleted(MAX, at) |
| archived(n) | 同じ参照 | 同じ参照 | deleted(n, at) |
| deleted | 同じ参照 | 同じ参照 | 同じ参照 |

fx: open(n) → `[notifyPosted(n)]`、full → `[notifyPosted(MAX)]`、archived → `[]`、deleted → `[notifyDeleted, purgeAttachments]`。

decidePost: duplicateOf があれば state に関係なく duplicate（deleted を除く: ThreadNotFound）、open(n) → number(n+1)、full → ThreadFull、archived → ThreadArchived、deleted → ThreadNotFound。

## Task 2: `specs/attachment-lifecycle.qnt` + `attachment-lifecycle.ts`

### Spec

- vars: `att: id -> Pending(expiresAt) | Attached(post) | Swept | Deleted`、`postAtts: post -> Set[id]`、`clock`
- actions: `upload`、`tick`、`attach(post, ids)`（≤ 4、全部 pending かつ未期限切れのときだけ）、`sweep(id)`（pending かつ期限切れだけ）、`delete(id)`（モデレーション）
- invariants: `attachedNeverSwept`（`postAtts` に入った id は Swept にならない）、`atMostFourPerPost`、`sweptOnlyExpired`
- instance `bugSweepIgnoresState`（sweep が状態を見ない）→ `attachedNeverSwept` が破れる。witness `neverSwept`

### TS

```ts
export type AttachmentLifecycle =
  | { readonly kind: 'pending'; readonly expiresAt: EpochMillis }
  | { readonly kind: 'attached'; readonly attachedAt: EpochMillis }
  | { readonly kind: 'swept' }
  | { readonly kind: 'deleted'; readonly deletedAt: EpochMillis };
export type AttachmentEvent = { kind: 'attach'; now } | { kind: 'sweep'; now } | { kind: 'delete'; at };
export type AttachmentEffect = { readonly kind: 'deleteObject' };
export const transition; export const fx; export const uploaded(now, ttlMs?): AttachmentLifecycle;
export const fromAttachmentState(state: AttachmentState): AttachmentLifecycle;
/** create_thread / post の attachment_ids を検査する（≤4、重複なし、全部 pending かつ未期限切れ）。 */
export const checkAttachable(ids, lookup: (id) => AttachmentLifecycle | null, now): Result<readonly AttachmentID[], ValidationError | AttachmentNotFoundError | AttachmentExpiredError | AttachmentDeniedError>;
```

表: pending + attach(now < expiresAt) → attached(now)、pending + attach(now ≥ expiresAt) → 同じ参照、pending + sweep(now ≥ expiresAt) → swept、pending + sweep(早い) → 同じ参照、attached + sweep → 同じ参照、* + delete → deleted（swept / deleted は同じ参照）。fx: swept / deleted → `[deleteObject]`、他は `[]`。

## Task 3: `specs/realtime-catchup.qnt` + `thread-stream.ts` + `room.ts`

### Spec（設計書 §2.3 / §10）

- server: `committed: int`、`commitBudget`（有限回）、notify 成功時に room の接続へ合図を積む / 失敗（`notifyFails`）
- room: `roomLastNo`（`ctx.storage` の lastNo）、`roomHasClient`（half-open で false になる）
- 飛んでいる合図: `signals: Set[int]`（配送は任意の順 = 入れ替わり、`drop`、配送後も残す = 重複）
- client: `thread-stream.ts` の State をそのまま（phase、`lastSeenNo`、`targetNo`、pull）+ 表示 `shown: List[int]`
- 飛んでいる pull: `minSnap`（発行時の committed）。応答は `[minSnap, committed]` の任意のスナップショットから `LIMIT` 件で切る（limit-cut）。失敗もある
- actions: `commit`、`deliverSignal` / `dropSignal`、`halfOpen`、`dialOk` / `dialFail`、`drop`、`retryFires`、`tick`、`hide` / `show`、`online`、`respond` / `pullFail`、`lagRetryFires`。client 側は `driverStep(event)` = transition → fx を ghost に記録 → issued
- invariants: `shownIsCommittedPrefix`（shown = 1..lastSeenNo かつ lastSeenNo ≤ committed）、`noDuplicateNo`、`singleFlight`（発行した pull − 応答済み ≤ 1）、`caughtUpWhenQuiescent`（`quiescent` = 合図が空・pull idle・表示中・最後の commit の後に表示中の tick を処理した → lastSeenNo = committed）
- instances: `correct`、`bugAdvanceOnEmpty`（空の応答で lastSeenNo を target まで進める → prefix が破れる）、`bugIgnoreTickWhileInflight`（inflight 中の tick を捨てる → caughtUp が破れる）
- witness: `neverQuiescentWithPosts`（committed > 0 で quiescent に届く）、`neverLimitCut`

### TS: `thread-stream.ts`

```ts
export type Mark = 'requested' | 'started';
export type StreamPhase<S> =
  | { readonly kind: 'connecting'; readonly attempt: number; readonly dial: Mark }
  | { readonly kind: 'open'; readonly socket: S }
  | { readonly kind: 'backoff'; readonly attempt: number; readonly delayMs: number; readonly timer: Mark }
  | { readonly kind: 'closing'; readonly socket: S }   // hidden で閉じる / 遅れて開いたソケットを閉じる。issued で hidden へ
  | { readonly kind: 'hidden' };
export type StreamPull =
  | { readonly kind: 'idle' }
  | { readonly kind: 'requested' }
  | { readonly kind: 'inflight'; readonly afterNo: number; readonly followUp: 'none' | 'needed' }
  | { readonly kind: 'lagging'; readonly timer: Mark };   // 再試行は LAG_RETRY_MS（1 s）固定
export type StreamState<S> = { readonly phase: StreamPhase<S>; readonly lastSeenNo: number; readonly targetNo: number; readonly pull: StreamPull };
export type StreamEvent<S> =
  | { kind: 'opened'; socket: S } | { kind: 'dropped'; socket: S; jitter: number } | { kind: 'retry' }
  | { kind: 'signaled'; lastNo: number } | { kind: 'pulled'; afterNo: number; lastNo: number | null; hasMore: boolean }
  | { kind: 'pullFailed'; jitter: number } | { kind: 'lagRetry' }
  | { kind: 'visible' } | { kind: 'hidden' } | { kind: 'online' } | { kind: 'tick' } | { kind: 'issued' };
export type StreamEffect<S> =
  | { kind: 'connect' } | { kind: 'pull'; afterNo: number } | { kind: 'scheduleRetry'; delayMs: number }
  | { kind: 'schedulePullRetry'; delayMs: number } | { kind: 'closeSocket'; socket: S };
export const initialStream: <S>(lastSeenNo: number) => StreamState<S>;
export const backoffDelay: (attempt: number, jitter: number) => number; // floor(jitter * min(30_000, 500 * 2^attempt))
export const transition; export const fx; export const isVisible;
```

規則（設計書 §2.3）:

- pull の起点: `opened`（subscribe の後）、`visible`、`online`、表示中の `tick`、`signaled`（lastNo > lastSeenNo のとき）、応答の後に `hasMore` か `lastSeenNo < targetNo`、`lagRetry`
- 起点が来たとき pull が idle / lagging なら requested、inflight なら `followUp: 'needed'`、requested ならそのまま
- `pulled`: 応答の lastNo（null = 空）で `lastSeenNo = max(lastSeenNo, lastNo)`。空で `lastSeenNo < targetNo` なら lagging（backoff。lastSeenNo は進めない）。`hasMore` / `followUp` / `lastSeenNo < targetNo` なら requested、それ以外は idle
- `dropped`: open で同じソケットなら backoff(0)、connecting なら backoff(attempt)、他は同じ参照。`retry`: backoff(armed) → connecting(attempt+1)
- `hidden`: open → closing(socket)、connecting / backoff → hidden、lagging → idle。`visible`: hidden → connecting(0) + pull
- `opened` が hidden / closing / backoff で来たら closing(そのソケット)（遅れて開いたもの）

fx: connecting(requested) → connect、backoff(requested) → scheduleRetry、closing → closeSocket、pull requested → `pull(afterNo = lastSeenNo)`、lagging(requested) → schedulePullRetry。issued: requested → started / inflight(afterNo = lastSeenNo, none)、closing → hidden。

`online`: backoff → connecting(0) + 表示中なら pull。`tick` は backoff / connecting でも HTTP で pull する。

### TS: `room.ts`

```ts
export type RoomState<S> =
  | { readonly kind: 'idle'; readonly lastNo: number }
  | { readonly kind: 'greeting'; readonly lastNo: number; readonly socket: S }
  | { readonly kind: 'broadcasting'; readonly lastNo: number }
  | { readonly kind: 'closing'; readonly lastNo: number; readonly socket: S; readonly code: number; readonly reason: string };
export type RoomEvent<S> = { kind: 'accept'; socket: S } | { kind: 'message'; socket: S } | { kind: 'closed'; socket: S; code: number; reason: string } | { kind: 'errored'; socket: S } | { kind: 'notify'; lastNo: number };
export type RoomSignal = { readonly type: 'posted'; readonly lastNo: number };
export type RoomEffect<S> = { kind: 'send'; socket: S; signal: RoomSignal } | { kind: 'broadcast'; signal: RoomSignal } | { kind: 'storeLastNo'; lastNo: number } | { kind: 'closeSocket'; socket: S; code: number; reason: string };
export const restoreRoom: (storedLastNo: number | null) => RoomState<never>;
```

表: idle + accept → greeting、idle + message → 同じ参照（ping 以外は捨てる）、idle + closed → closing(`sendableCloseCode(code)`, reason)、idle + errored → closing(1011)、idle + notify(n > lastNo) → broadcasting(n)、idle + notify(n ≤ lastNo) → 同じ参照、それ以外の state は全 event で同じ参照（1 イベントで捨てる）。fx: greeting → lastNo > 0 なら `[send(socket, posted lastNo)]`、broadcasting → `[storeLastNo, broadcast]`、closing → `[closeSocket]`、idle → `[]`。

板の部屋（`board:{slug}`、alarm で約 1 秒ごとにまとめて送る）は Phase 2 の realtime ストリームで足す。

## Task 4: 葉のモジュール（各 1 commit）

| ファイル | 公開する関数 | 表テストの軸 |
| --- | --- | --- |
| `limits.ts` | 定数（`MAX_POSTS_PER_THREAD` 1000、`MAX_ATTACHMENTS_PER_POST` 4、`INLINE_BODY_MAX_BYTES` 64 KiB、既定の `MAX_BODY_BYTES` / `MAX_IMAGE_BYTES` / `MAX_ATTACHMENT_BYTES` / `MAX_BASE64_ATTACHMENT_BYTES`、`EXCERPT_CHARS` 280、`ATTACHMENT_TTL_MS` 24h、`DEFAULT_READ_MAX_CHARS` 20k）、`utf8ByteLength`、`checkBody(body, maxBytes) → Result<{bytes, storage: 'inline' \| 'r2'}, BodyTooLargeError>`、`excerptOf`、`parseLimits(vars) → Result<Limits, ValidationError>`、`requestBodyLimit(limits)` | 境界（ちょうど / 1 超え）、サロゲートペア、空文字 |
| `attachment-kind.ts` | `detectKind({ head, bytes, filename }, limits) → Result<{ kind: 'image'; mime } \| { kind: 'file'; mime }, AttachmentTooLargeError \| AttachmentDeniedError>`、`DEFAULT_DENYLIST` | png / jpeg / gif87a / gif89a / webp / svg（file）/ pdf / 不明、MZ / ELF / Mach-O / `#!`、拡張子の denylist、image の上限超え → file、file の上限超え |
| `filename.ts` | `normalizeFilename(raw) → string`、`extensionOf(name) → string \| null` | パス区切り、制御文字、先頭のドット、NFC、255 バイト（コードポイントを割らない）、空 → `file` |
| `trip.ts` | `parseAuthor(raw) → Result<{ name, secret: string \| null }, ValidationError>`、`formatTrip(digest: Uint8Array) → Trip`（base64url の先頭 10 文字）、`resolveAuthor(raw, hmac) → ResultAsync<Author, ValidationError>`、`displayAuthor(author)` | `#` なし / あり / 空の秘密 / 空の名前、`◆` → `◇`、NFC、先頭 10 文字 |
| `cursor.ts` | `encodeUpdatesCursor(seq)` / `decodeUpdatesCursor(cursor) → Result<number, ValidationError>`、`encodePageCursor({ at, id })` / `decodePageCursor` | 往復、壊れた文字列、負数、版の違い |
| `markdown-policy.ts` | `LINK_REL`、`policyUrl(url, key, { origin, imageIDs }) → string`（許可しないものは `''`）、`parseReplyRefs(markdown) → PostNo[]` | `/files/<ULID>` 相対 / 同一 origin / 別 origin、image でない添付、`javascript:` / `data:`、http / https / mailto、`>>N` |
| `schemas.ts` | MCP ツールの入力 schema（snake_case の wire 名）と `toValidationError(zodError)` | 各フィールドの境界、`read_thread` の窓は 1 つだけ、`upload_attachment` は url か base64 のどちらか |

## Task 5: 仕上げ

1. `mise exec -- pnpm exec mutator --since phase-1 --reporter agent`（domain 全体）で survivor 0 を確かめる。等価なものだけ `mutator.accepted.json` に理由付きで入れる
2. `pnpm typecheck` / `pnpm lint` / `pnpm test` / `pnpm spec:typecheck`
3. 報告: commit、spec ごとの invariant の結果、mutation の結果、契約への要望（下）

## 契約への要望（integrator へ）

- `AttachmentState` に swept / deleted が無い。オートマトンは `attachment-lifecycle.ts` の独自の型で持つ
- `archived` に入る操作が §8.1 に無い。`archive` event は用意したが、呼ぶ tool / cron は未定
- トリップの長さ: 設計書 §8.3 は 10 文字、`packages-domain.md` の例は 8 文字。設計書に合わせた
